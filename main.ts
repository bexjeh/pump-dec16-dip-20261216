// Second-Wind Dip Ladder — pump.fun 6H paper sprint bot (Dec 16 edition).
// Strategy, measured on the dev window: buy a measured dip only after the
// price bounces off a fresh trough, top the position up toward a small
// fixed target while the gain stays above -10%, take profit at +30% and
// cut at -12%. Breadth across many coins, tiny size per coin, no crowd
// chasing: in this window crowd entries and large adds both measured
// deeply negative, while small dip probes with top-up adds stayed
// positive even at double fees and on the first half of the window.
import { createInterface } from "node:readline";

const CFG = {
  minRealSol: 13,        // liquidity floor before a curve is tracked
  dipFloor: 0.55,        // price/peak band that counts as a real dip
  dipCeil: 0.70,
  bounceMult: 1.06,      // rebound off the trough required to enter
  troughAgeSlots: 40,    // trough must be this fresh
  probeSol: 0.45,        // entry size cap, also the top-up target
  addGainFloor: -0.10,   // adds allowed while gain is above this
  takeProfit: 0.30,
  stopLoss: -0.12,
  cooldownSlots: 600,    // wait before re-entering an exited coin
  haltDrawdown: 0.30,    // equity halt: no new buys past this drawdown
  maxOpen: 5,
  reserveFrac: 0.0099,   // stay under the 1%-of-real-reserve order cap
};

type Curve = {
  peakPx: number; troughPx: number; troughSlot: number;
  px: number; realSol: number; vQuote: number; vToken: number;
  seenSlot: number; graduated: boolean;
};
type Position = { openedSlot: number; wasFilled: boolean };

const curves = new Map<string, Curve>();
const positions = new Map<string, Position>();
const exitedAt = new Map<string, number>();
const inFlight = new Map<string, string>(); // client_id -> mint
const inFlightMints = new Set<string>();
let orderSeq = 0;
let equityPeak = 10;

const solOf = (lamports: unknown) => Number(lamports ?? 0) / 1e9;

// Liquidation value of a token balance on its bonding curve, capped by
// what the real reserves can actually pay out.
function exitValueSol(c: Curve, tokenUnits: number): number {
  if (tokenUnits <= 0 || c.vToken <= 0) return 0;
  const curveOut = c.vQuote - (c.vQuote * c.vToken) / (c.vToken + tokenUnits);
  return Math.max(0, Math.min(curveOut, c.realSol * 0.995));
}

function trackEvent(ev: any, slot: number, touched: Set<string>) {
  const mint = String(ev.mint ?? "");
  if (!mint) return;
  touched.add(mint);
  let c = curves.get(mint);
  if (!c) {
    c = { peakPx: 0, troughPx: Number.POSITIVE_INFINITY, troughSlot: -1e6,
          px: 0, realSol: 0, vQuote: 0, vToken: 0, seenSlot: slot, graduated: false };
    curves.set(mint, c);
  }
  if (ev.event === "CompleteEvent") { c.graduated = true; return; }
  const vq = solOf(ev.virtual_quote_reserves ?? ev.virtual_sol_reserves);
  const vt = Number(ev.virtual_token_reserves ?? 0) / 1e6;
  const real = solOf(ev.real_quote_reserves ?? ev.real_sol_reserves);
  if (vq <= 0 || vt <= 0) return;
  c.vQuote = vq; c.vToken = vt; c.realSol = real; c.seenSlot = slot; c.px = vq / vt;
  // Peak and trough staging only counts on liquid curves; the trough is
  // the minimum since the peak, reset whenever a new peak prints.
  if (real >= CFG.minRealSol) {
    if (c.px > c.peakPx) { c.peakPx = c.px; c.troughPx = c.px; c.troughSlot = slot; }
    else if (c.px < c.troughPx) { c.troughPx = c.px; c.troughSlot = slot; }
  }
}

function handleBatch(msg: any) {
  const slot = Number(msg.slot ?? 0);
  const touched = new Set<string>();
  for (const ev of msg.events ?? []) trackEvent(ev, slot, touched);

  for (const fill of msg.fills ?? []) {
    const mint = inFlight.get(String(fill.client_id));
    if (mint !== undefined) {
      inFlight.delete(String(fill.client_id));
      inFlightMints.delete(mint);
    }
    if (fill.side === "sell" && fill.status === "filled") {
      exitedAt.set(String(fill.mint), Number(fill.slot ?? slot));
      positions.delete(String(fill.mint));
    }
  }

  const account = msg.account ?? {};
  const cashSol = solOf(account.cash_lamports);
  const book = new Map<string, { tokens: number; rawTokens: string; costSol: number }>();
  for (const p of account.positions ?? []) {
    // Dust left after a full sell must not resurrect the position or
    // block a slot: below the 0.01 SOL round-trip floor it is ignored.
    if (solOf(p.cost_lamports) < 0.01) {
      const stale = positions.get(String(p.mint));
      if (stale && stale.wasFilled && !inFlightMints.has(String(p.mint))) {
        exitedAt.set(String(p.mint), slot);
        positions.delete(String(p.mint));
      }
      continue;
    }
    book.set(String(p.mint), {
      tokens: Number(p.token_amount ?? 0) / 1e6,
      rawTokens: String(p.token_amount ?? "0"),
      costSol: solOf(p.cost_lamports),
    });
    const held = positions.get(String(p.mint));
    if (held) held.wasFilled = true;
    else positions.set(String(p.mint), { openedSlot: slot, wasFilled: true });
  }
  // Drop placeholders whose buy never filled, and filled positions that
  // have left the book (sold or flattened by the harness).
  for (const [mint, pos] of [...positions]) {
    if (book.has(mint) || inFlightMints.has(mint)) continue;
    if (pos.wasFilled) { exitedAt.set(mint, slot); positions.delete(mint); }
    else if (slot - pos.openedSlot > 300) positions.delete(mint);
  }

  let equity = cashSol;
  for (const [mint, b] of book) {
    const c = curves.get(mint);
    if (c) equity += exitValueSol(c, b.tokens);
  }
  equityPeak = Math.max(equityPeak, equity);
  const halted = equity < equityPeak * (1 - CFG.haltDrawdown);

  const orders: any[] = [];
  const usedThisBatch = new Set<string>();
  const place = (side: string, mint: string, amount: string) => {
    if (orders.length >= 16 || usedThisBatch.has(mint)) return false;
    usedThisBatch.add(mint);
    orderSeq += 1;
    const clientId = "o" + orderSeq;
    inFlight.set(clientId, mint);
    inFlightMints.add(mint);
    if (side === "buy") {
      orders.push({ side, client_id: clientId, mint, quote_lamports: amount, max_slippage_bps: 10000 });
    } else {
      orders.push({ side, client_id: clientId, mint, token_amount: amount, max_slippage_bps: 10000 });
    }
    return true;
  };
  const buySol = (mint: string, sol: number) =>
    place("buy", mint, String(Math.floor(sol * 1e9)));

  // Exits first: harvest +30% winners, cut -12% losers, recycle slots.
  for (const [mint, b] of book) {
    const c = curves.get(mint);
    if (!c || b.costSol <= 0 || b.tokens <= 0) continue;
    const gain = exitValueSol(c, b.tokens) / b.costSol - 1;
    if ((gain >= CFG.takeProfit || gain <= CFG.stopLoss) && !inFlightMints.has(mint)) {
      place("sell", mint, b.rawTokens);
    }
  }

  // Top-up adds: bring each open coin toward the small target while its
  // gain is still above the floor; sizing respects the reserve cap.
  if (!halted) {
    for (const [mint, pos] of [...positions]) {
      const c = curves.get(mint);
      if (!c || c.graduated || inFlightMints.has(mint) || usedThisBatch.has(mint)) continue;
      if (!touched.has(mint)) continue;
      const b = book.get(mint);
      const costSol = b ? b.costSol : 0;
      const gain = b && costSol > 0 ? exitValueSol(c, b.tokens) / costSol - 1 : 0;
      if (gain <= CFG.addGainFloor || costSol >= CFG.probeSol) continue;
      const size = Math.min(CFG.probeSol - costSol, cashSol * 0.85, c.realSol * CFG.reserveFrac);
      if (size >= 0.02) buySol(mint, size);
    }
  }

  // Fresh dip entries, best liquidity-weighted dip first.
  let freeSlots = CFG.maxOpen - positions.size -
    [...inFlightMints].filter((m) => !positions.has(m)).length;
  if (!halted && freeSlots > 0 && cashSol > 0.3) {
    const candidates: Array<[number, string, Curve]> = [];
    for (const mint of touched) {
      const c = curves.get(mint)!;
      if (positions.has(mint) || inFlightMints.has(mint) || c.graduated) continue;
      if (slot - (exitedAt.get(mint) ?? -1e9) < CFG.cooldownSlots) continue;
      if (c.peakPx <= 0 || c.px <= 0 || slot - c.seenSlot > 400) continue;
      const ratio = c.px / c.peakPx;
      const isDip = c.realSol >= CFG.minRealSol &&
        ratio >= CFG.dipFloor && ratio <= CFG.dipCeil &&
        c.troughPx > 0 && c.px >= c.troughPx * CFG.bounceMult &&
        slot - c.troughSlot <= CFG.troughAgeSlots;
      if (isDip) candidates.push([c.realSol * (1 - ratio), mint, c]);
    }
    candidates.sort((a, b) => b[0] - a[0]);
    for (const [, mint, c] of candidates) {
      if (freeSlots <= 0) break;
      const size = Math.min(CFG.probeSol, cashSol * 0.5, c.realSol * CFG.reserveFrac);
      if (size < 0.02) continue;
      if (buySol(mint, size)) {
        c.peakPx = c.px; c.troughPx = c.px; c.troughSlot = slot;
        positions.set(mint, { openedSlot: slot, wasFilled: false });
        freeSlots -= 1;
      }
    }
  }

  process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "batch") handleBatch(msg);
});
