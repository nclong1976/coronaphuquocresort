/**
 * Baccarat — nhiều bàn chơi, mỗi bàn có một người chia bài (dealer) hoạt hình,
 * bố cục kiểu "live baccarat": khung hình bàn nỉ nằm ngang phía trên, bên dưới là
 * bảng cược hình vòm (Nhà Con / Hòa / Nhà Cái) kèm bài mini + điểm, bảng kết quả hai bên
 * và thanh số dư.
 *
 * Mọi chuyển động của dealer được dựng từ đúng các lá bài của ván hiện tại:
 *   rút lá từ shoe → trượt lá úp trên nỉ tới ô (lá Nhà Con chuyền sang tay trái) → lật ngửa,
 *   lần lượt P1 → B1 → P2 → B2 → (lá thứ 3 Nhà Con) → (lá thứ 3 Nhà Cái),
 *   sau đó camera zoom cận bài, hai tay dealer xòe trên bàn, băng kết quả hiện lên,
 *   rồi thu bài về khay bỏ bài.
 *
 * Đã đăng nhập: kết quả lấy từ server (`/api/games/baccarat`), số dư theo ví thật.
 * Chưa đăng nhập: chơi thử offline với luật rút lá thứ 3 chuẩn.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowLeft, Plus, ChevronRight, Trash2, Play, WifiOff } from 'lucide-react';
import { gameApi } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useWallet } from '../context/WalletContext';
import { useStore } from '../store/useStore';

// ---------------------------------------------------------------------------
// Bàn chơi & dealer
// ---------------------------------------------------------------------------

type HairStyle = 'long' | 'bun' | 'short';

interface TableConfig {
  id: string;
  name: string;
  dealer: string;
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  /** Màu trang phục. Váy cộc tay để lộ cánh tay, vest thì tay áo dài. */
  outfit: string;
  outfitStyle: 'dress' | 'vest';
  felt: string;
  feltDark: string;
  min: number;
  max: number;
  /** Hệ số thời lượng động tác (1 = bình thường, nhỏ hơn = nhanh hơn). */
  speed: number;
}

const TABLES: TableConfig[] = [
  { id: 'bac01', name: 'Baccarat 01', dealer: 'Linh', skin: '#f1c9a5', hair: '#a8773f', hairStyle: 'long', outfit: '#c81e1e', outfitStyle: 'dress', felt: '#c9a24a', feltDark: '#8a6420', min: 10, max: 5000, speed: 1 },
  { id: 'bac02', name: 'Baccarat VIP 02', dealer: 'Mai', skin: '#eab792', hair: '#2a1a10', hairStyle: 'bun', outfit: '#111827', outfitStyle: 'dress', felt: '#c9a24a', feltDark: '#7c5a1a', min: 50, max: 20000, speed: 0.9 },
  { id: 'bac03', name: 'Baccarat Rồng Vàng 03', dealer: 'Hùng', skin: '#d6a07a', hair: '#0b0b0b', hairStyle: 'short', outfit: '#1f2937', outfitStyle: 'vest', felt: '#2f7a4f', feltDark: '#123d26', min: 100, max: 50000, speed: 1.05 },
  { id: 'bac04', name: 'Baccarat Kim Cương 04', dealer: 'Vy', skin: '#f6d2b5', hair: '#4a2c17', hairStyle: 'long', outfit: '#6d28d9', outfitStyle: 'dress', felt: '#1f5f86', feltDark: '#0b2c42', min: 500, max: 100000, speed: 0.85 },
];

// ---------------------------------------------------------------------------
// Bài & luật
// ---------------------------------------------------------------------------

type Suit = '♠' | '♥' | '♦' | '♣';
type Side = 'PLAYER' | 'BANKER' | 'TIE';
type SlotKey = 'P1' | 'P2' | 'P3' | 'B1' | 'B2' | 'B3';

interface Card {
  rank: string;
  suit: Suit;
  value: number; // điểm baccarat 0..9
}

interface RoundOutcome {
  player: Card[];
  banker: Card[];
  playerScore: number;
  bankerScore: number;
  result: Side;
  winAmount: number; // tổng tiền trả về (gồm cả vốn)
  serverBalance?: number;
}

const SUITS: Suit[] = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function rand(n: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % n;
}

function rankValue(rank: string): number {
  if (rank === 'A') return 1;
  const n = parseInt(rank, 10);
  return Number.isFinite(n) && n < 10 ? n : 0;
}

/** Server chỉ trả điểm (0..9) → dựng mặt bài hiển thị tương ứng. */
function cardFromValue(v: number): Card {
  const rank = v === 1 ? 'A' : v >= 2 && v <= 9 ? String(v) : ['10', 'J', 'Q', 'K'][rand(4)];
  return { rank, suit: SUITS[rand(4)], value: rankValue(rank) };
}

function drawLocalCard(): Card {
  const rank = RANKS[rand(13)];
  return { rank, suit: SUITS[rand(4)], value: rankValue(rank) };
}

const score = (cards: Card[]) => cards.reduce((s, c) => s + c.value, 0) % 10;

/** Luật Punto Banco chuẩn cho chế độ chơi thử. */
function playLocalRound(bets: Record<Side, number>): RoundOutcome {
  const player = [drawLocalCard(), drawLocalCard()];
  const banker = [drawLocalCard(), drawLocalCard()];
  let p = score(player);
  let b = score(banker);
  if (p < 8 && b < 8) {
    let playerThird: Card | null = null;
    if (p <= 5) {
      playerThird = drawLocalCard();
      player.push(playerThird);
      p = score(player);
    }
    let bankerDraws: boolean;
    if (!playerThird) bankerDraws = b <= 5;
    else {
      const t = playerThird.value;
      if (b <= 2) bankerDraws = true;
      else if (b === 3) bankerDraws = t !== 8;
      else if (b === 4) bankerDraws = t >= 2 && t <= 7;
      else if (b === 5) bankerDraws = t >= 4 && t <= 7;
      else if (b === 6) bankerDraws = t === 6 || t === 7;
      else bankerDraws = false;
    }
    if (bankerDraws) {
      banker.push(drawLocalCard());
      b = score(banker);
    }
  }
  const result: Side = p > b ? 'PLAYER' : b > p ? 'BANKER' : 'TIE';
  let winAmount = 0;
  if (result === 'PLAYER') winAmount += bets.PLAYER * 2;
  if (result === 'BANKER') winAmount += bets.BANKER * 1.95;
  if (result === 'TIE') winAmount += bets.TIE * 9 + bets.PLAYER + bets.BANKER;
  return { player, banker, playerScore: p, bankerScore: b, result, winAmount };
}

// ---------------------------------------------------------------------------
// Hình học khung hình (hệ toạ độ 640 x 360 — 16:9)
// ---------------------------------------------------------------------------

const W = 640;
const H = 360;
type Pt = { x: number; y: number };

const SHOE: Pt = { x: 552, y: 238 };
const SHOE_MOUTH: Pt = { x: 526, y: 252 };
const TRAY: Pt = { x: 90, y: 240 };
const HANDOFF: Pt = { x: 318, y: 268 };
const REST_L: Pt = { x: 290, y: 236 };
const REST_R: Pt = { x: 350, y: 236 };
const CARD_Y = 288;
const SLOTS: Record<SlotKey, Pt> = {
  P1: { x: 150, y: CARD_Y },
  P2: { x: 210, y: CARD_Y },
  P3: { x: 270, y: CARD_Y },
  B1: { x: 370, y: CARD_Y },
  B2: { x: 430, y: CARD_Y },
  B3: { x: 490, y: CARD_Y },
};
const SLOT_ORDER: SlotKey[] = ['P1', 'P2', 'P3', 'B1', 'B2', 'B3'];
const CARD_W = 54;
const CARD_H = 76;
const ARM = 96; // cánh tay trên = cẳng tay
const SHOULDER_L: Pt = { x: 274, y: 158 };
const SHOULDER_R: Pt = { x: 366, y: 158 };
const ZOOM = 1.5;

const pctX = (x: number) => `${(x / W) * 100}%`;
const pctY = (y: number) => `${(y / H) * 100}%`;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** IK 2 khớp: path vai → khuỷu → bàn tay (khuỷu hướng ra ngoài) + đoạn tay áo. */
function armGeometry(s: Pt, h: Pt, side: 'L' | 'R') {
  const dx = h.x - s.x;
  const dy = h.y - s.y;
  const d = Math.max(1, Math.min(Math.hypot(dx, dy), ARM * 2 - 0.5));
  const a = Math.acos(Math.min(1, d / (2 * ARM)));
  const base = Math.atan2(dy, dx);
  const ang = base + (side === 'L' ? a : -a);
  const e = { x: s.x + ARM * Math.cos(ang), y: s.y + ARM * Math.sin(ang) };
  const sleeve = { x: s.x + (e.x - s.x) * 0.42, y: s.y + (e.y - s.y) * 0.42 };
  const len = Math.hypot(h.x - e.x, h.y - e.y) || 1;
  const ux = (e.x - h.x) / len;
  const uy = (e.y - h.y) / len;
  return {
    arm: `M${r1(s.x)} ${r1(s.y)} L${r1(e.x)} ${r1(e.y)} L${r1(h.x)} ${r1(h.y)}`,
    shortSleeve: `M${r1(s.x)} ${r1(s.y)} L${r1(sleeve.x)} ${r1(sleeve.y)}`,
    cuff: `M${r1(h.x + ux * 16)} ${r1(h.y + uy * 16)} L${r1(h.x + ux * 7)} ${r1(h.y + uy * 7)}`,
  };
}

// ---------------------------------------------------------------------------
// Trạng thái hoạt cảnh
// ---------------------------------------------------------------------------

type Holder = 'L' | 'R' | 'slot' | 'tray';

interface TableCard {
  id: number;
  card: Card;
  slot: SlotKey;
  holder: Holder;
  faceUp: boolean;
  stack: number;
  gone: boolean;
}

interface Scene {
  lean: number;
  handL: Pt;
  handR: Pt;
  /** Bàn tay xòe phẳng (mở bài) thay vì khum cầm bài. */
  open: boolean;
  dur: number;
  cards: TableCard[];
}

const INITIAL_SCENE: Scene = { lean: 0, handL: REST_L, handR: REST_R, open: false, dur: 0.4, cards: [] };

const CHIPS = [10, 50, 100, 500, 1000, 5000];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const HISTORY_KEY = 'baccarat_table_history_v1';

function loadHistory(): Record<string, Side[]> {
  try {
    return JSON.parse(sessionStorage.getItem(HISTORY_KEY) || '{}');
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Component gốc: sảnh chọn bàn ↔ bàn chơi
// ---------------------------------------------------------------------------

export function Baccarat({ onBack }: { onBack: () => void }) {
  const [tableId, setTableId] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<string, Side[]>>(loadHistory);

  const pushHistory = useCallback((id: string, r: Side) => {
    setHistory((prev) => {
      const next = { ...prev, [id]: [...(prev[id] || []), r].slice(-120) };
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const table = TABLES.find((t) => t.id === tableId);
  if (table) {
    return (
      <BaccaratTable
        key={table.id}
        table={table}
        history={history[table.id] || []}
        onResult={(r) => pushHistory(table.id, r)}
        onLobby={() => setTableId(null)}
        onSwitch={setTableId}
      />
    );
  }
  return <Lobby onBack={onBack} onSelect={setTableId} history={history} />;
}

function Lobby({ onBack, onSelect, history }: { onBack: () => void; onSelect: (id: string) => void; history: Record<string, Side[]> }) {
  return (
    <div className="relative flex min-h-screen w-full flex-col bg-[#0a0806] text-slate-100 max-w-md lg:max-w-5xl mx-auto font-sans">
      <div className="sticky top-0 z-20 flex items-center gap-3 p-4 bg-gradient-to-b from-black to-black/80 backdrop-blur border-b border-yellow-600/30">
        <button onClick={onBack} className="flex size-10 items-center justify-center rounded-full bg-black/60 text-yellow-500 border border-yellow-500/30">
          <ArrowLeft size={22} />
        </button>
        <div>
          <h1 className="text-yellow-400 font-black tracking-[0.2em] uppercase text-sm">Baccarat</h1>
          <p className="text-[10px] text-white/50 uppercase tracking-widest">Chọn bàn chơi</p>
        </div>
      </div>
      <div className="p-4 grid gap-4 lg:grid-cols-2">
        {TABLES.map((t) => {
          const h = history[t.id] || [];
          return (
            <button key={t.id} onClick={() => onSelect(t.id)} className="text-left rounded-2xl overflow-hidden border border-yellow-600/30 hover:border-yellow-400/80 transition-colors bg-[#15110b] shadow-[0_6px_24px_rgba(0,0,0,0.6)]">
              <div className="relative aspect-video">
                <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
                  <StaticBackdrop table={t} />
                  <DealerFigure table={t} gaze={{ x: 0, y: 0.4 }} talking={false} />
                  <Felt table={t} />
                  <ArmStatic a={armGeometry(SHOULDER_L, REST_L, 'L')} table={t} />
                  <ArmStatic a={armGeometry(SHOULDER_R, REST_R, 'R')} table={t} />
                  <HandShape p={REST_L} side="L" skin={t.skin} open={false} />
                  <HandShape p={REST_R} side="R" skin={t.skin} open={false} />
                </svg>
                <div className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-bold">
                  <span className="size-1.5 rounded-full bg-red-500 animate-pulse" /> MỞ BÀN
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 pt-3">
                <div className="min-w-0">
                  <div className="text-white font-black truncate">{t.name}</div>
                  <div className="text-[11px] text-yellow-300/90 font-semibold">Dealer {t.dealer}</div>
                </div>
                <div className="text-right text-[11px] text-white/70 shrink-0">
                  {money(t.min)} – {money(t.max)}
                  <div className="text-white/40">{h.length} ván</div>
                </div>
              </div>
              <div className="flex gap-1 px-4 py-3 overflow-hidden">
                {h.slice(-20).map((r, i) => (
                  <BeadDot key={i} r={r} small />
                ))}
                {h.length === 0 && <span className="text-[10px] text-white/40 uppercase tracking-widest">Chưa có ván nào</span>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bảng kết quả: bead road + big road
// ---------------------------------------------------------------------------

function BeadDot({ r, small = false }: { r: Side; small?: boolean; key?: React.Key }) {
  const cls = r === 'PLAYER' ? 'bg-blue-600' : r === 'BANKER' ? 'bg-red-600' : 'bg-green-600';
  const label = r === 'PLAYER' ? 'C' : r === 'BANKER' ? 'N' : 'H';
  return (
    <span className={`${cls} ${small ? 'size-4' : 'h-full'} aspect-square shrink-0 rounded-full flex items-center justify-center text-[8px] font-black text-white`}>
      {label}
    </span>
  );
}

const ROWS = 6;

function BeadRoad({ history }: { history: Side[] }) {
  const COLS = 10;
  const usedCols = Math.ceil(history.length / ROWS);
  const startCol = Math.max(0, usedCols - COLS);
  const shown = history.slice(startCol * ROWS);
  const stats = {
    total: history.length,
    B: history.filter((h) => h === 'BANKER').length,
    P: history.filter((h) => h === 'PLAYER').length,
    T: history.filter((h) => h === 'TIE').length,
  };
  const tag = (cls: string, l: string) => <span className={`size-3 rounded-full ${cls} text-white text-[7px] flex items-center justify-center`}>{l}</span>;
  return (
    <div className="flex h-full gap-1 rounded-md bg-white p-1 text-slate-800">
      <div className="flex flex-col justify-around text-[9px] font-bold pr-1 border-r border-slate-200 min-w-[34px]">
        <span className="flex items-center justify-between gap-1"><span className="text-slate-500">#</span>{stats.total}</span>
        <span className="flex items-center justify-between gap-1">{tag('bg-red-600', 'N')}{stats.B}</span>
        <span className="flex items-center justify-between gap-1">{tag('bg-blue-600', 'C')}{stats.P}</span>
        <span className="flex items-center justify-between gap-1">{tag('bg-green-600', 'H')}{stats.T}</span>
      </div>
      <div className="grid flex-1 grid-flow-col gap-px bg-slate-200" style={{ gridTemplateRows: `repeat(${ROWS}, minmax(0, 1fr))`, gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
        {Array.from({ length: ROWS * COLS }).map((_, i) => (
          <div key={i} className="bg-white p-[1px] flex items-center justify-center overflow-hidden">
            {shown[i] && <BeadDot r={shown[i]} />}
          </div>
        ))}
      </div>
    </div>
  );
}

interface BigCell {
  c: number;
  r: number;
  side: Side;
  ties: number;
}

function buildBigRoad(history: Side[]): BigCell[] {
  const cells: BigCell[] = [];
  const occupied = new Set<string>();
  let startCol = -1;
  let c = 0;
  let r = 0;
  let last: Side | null = null;
  let leadingTies = 0;
  for (const res of history) {
    if (res === 'TIE') {
      if (cells.length) cells[cells.length - 1].ties++;
      else leadingTies++;
      continue;
    }
    if (res !== last) {
      startCol++;
      while (occupied.has(`${startCol},0`)) startCol++;
      c = startCol;
      r = 0;
      last = res;
    } else if (r + 1 < ROWS && !occupied.has(`${c},${r + 1}`)) {
      r++;
    } else {
      c++; // "đuôi rồng": chạy ngang khi hết hàng
    }
    occupied.add(`${c},${r}`);
    cells.push({ c, r, side: res, ties: cells.length === 0 ? leadingTies : 0 });
  }
  return cells;
}

function BigRoad({ history }: { history: Side[] }) {
  const COLS = 16;
  const cells = useMemo(() => buildBigRoad(history), [history]);
  const maxCol = cells.reduce((m, x) => Math.max(m, x.c), 0);
  const offset = Math.max(0, maxCol - COLS + 1);
  const cw = 100 / COLS;
  const rh = 100 / ROWS;
  return (
    <div className="relative h-full rounded-md bg-white overflow-hidden">
      <svg viewBox={`0 0 ${COLS * 10} ${ROWS * 10}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        {Array.from({ length: COLS + 1 }).map((_, i) => (
          <line key={`v${i}`} x1={i * 10} y1={0} x2={i * 10} y2={ROWS * 10} stroke="#e2e8f0" strokeWidth={0.4} />
        ))}
        {Array.from({ length: ROWS + 1 }).map((_, i) => (
          <line key={`h${i}`} x1={0} y1={i * 10} x2={COLS * 10} y2={i * 10} stroke="#e2e8f0" strokeWidth={0.4} />
        ))}
      </svg>
      {cells
        .filter((x) => x.c >= offset)
        .map((x, i) => (
          <div key={i} className="absolute flex items-center justify-center" style={{ left: `${(x.c - offset) * cw}%`, top: `${x.r * rh}%`, width: `${cw}%`, height: `${rh}%` }}>
            <span className={`relative block h-[78%] aspect-square rounded-full border-2 ${x.side === 'BANKER' ? 'border-red-600' : 'border-blue-600'}`}>
              {x.ties > 0 && <span className="absolute left-1/2 top-1/2 h-[2px] w-[130%] -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-green-600" />}
            </span>
          </div>
        ))}
      {cells.length === 0 && <div className="absolute inset-0 flex items-center justify-center text-[10px] uppercase tracking-widest text-slate-400">Chưa có kết quả</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bàn chơi
// ---------------------------------------------------------------------------

function BaccaratTable({
  table,
  history,
  onResult,
  onLobby,
  onSwitch,
}: {
  table: TableConfig;
  history: Side[];
  onResult: (r: Side) => void;
  onLobby: () => void;
  onSwitch: (id: string) => void;
  key?: React.Key;
}) {
  const { token } = useAuth();
  const { balance: walletBalance, isOnline, setBalanceFromGame, syncBalance } = useWallet();
  const storeBalance = useStore((s) => s.user.balance);
  const updateStoreBalance = useStore((s) => s.updateBalance);
  const balance = token ? walletBalance : storeBalance;

  const [scene, setScene] = useState<Scene>(INITIAL_SCENE);
  const [phase, setPhase] = useState<'betting' | 'dealing' | 'result'>('betting');
  const [message, setMessage] = useState(`Xin chào, tôi là ${table.dealer}. Mời quý khách đặt cược!`);
  const [talking, setTalking] = useState(false);
  const [gaze, setGaze] = useState<Pt>({ x: 0, y: 0 });
  const [chip, setChip] = useState(CHIPS.find((c) => c >= table.min) ?? table.min);
  const [bets, setBets] = useState<Record<Side, number>>({ PLAYER: 0, BANKER: 0, TIE: 0 });
  const [winner, setWinner] = useState<Side | null>(null);
  const [zoom, setZoom] = useState(false);
  const [payout, setPayout] = useState<number | null>(null);
  const [lastWin, setLastWin] = useState(0);
  const [showTables, setShowTables] = useState(false);
  const [error, setError] = useState('');

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const totalBet = bets.PLAYER + bets.BANKER + bets.TIE;
  const k = table.speed;

  // Bài đã lật ngửa trên bàn → bài mini & điểm trên bảng cược (cập nhật đúng lúc dealer lật).
  const revealed = useMemo(() => {
    const up = scene.cards.filter((c) => c.faceUp && c.holder === 'slot').sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot));
    const P = up.filter((c) => c.slot[0] === 'P').map((c) => c.card);
    const B = up.filter((c) => c.slot[0] === 'B').map((c) => c.card);
    return { P, B, pScore: P.length ? score(P) : null, bScore: B.length ? score(B) : null };
  }, [scene.cards]);

  // --- Động tác cơ bản -------------------------------------------------------

  const step = useCallback(
    async (patch: (s: Scene) => Partial<Scene>, seconds: number, hold = 50) => {
      if (!alive.current) throw new Error('aborted');
      const dur = seconds * k;
      setScene((s) => ({ ...s, ...patch(s), dur }));
      await sleep(dur * 1000 + hold);
      if (!alive.current) throw new Error('aborted');
    },
    [k]
  );

  const say = useCallback((text: string) => {
    setMessage(text);
    setTalking(true);
    setTimeout(() => alive.current && setTalking(false), 1100);
  }, []);

  const lookAt = (p: Pt) => setGaze({ x: Math.max(-1, Math.min(1, (p.x - 320) / 200)), y: Math.max(0, Math.min(1, (p.y - 180) / 100)) });

  const setCard = (id: number, patch: Partial<TableCard>) => (s: Scene): Partial<Scene> => ({
    cards: s.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)),
  });

  /**
   * Rút một lá từ shoe, trượt úp trên mặt nỉ tới ô rồi lật ngửa.
   * Tay phải rút bài; lá Nhà Con được chuyền qua tay trái ở giữa bàn.
   */
  const dealAndReveal = useCallback(
    async (id: number, card: Card, slot: SlotKey) => {
      const target = SLOTS[slot];
      const isPlayer = slot[0] === 'P';

      // 1. Tay phải với tới miệng shoe.
      lookAt(SHOE);
      await step(() => ({ open: false, lean: 26, handR: { x: SHOE_MOUTH.x + 6, y: SHOE_MOUTH.y - 6 }, handL: REST_L }), 0.36);
      // 2. Kéo lá bài ra khỏi shoe, áp xuống nỉ.
      setScene((s) => ({ ...s, cards: [...s.cards, { id, card, slot, holder: 'R', faceUp: false, stack: 0, gone: false }] }));
      await step(() => ({ handR: { x: SHOE_MOUTH.x - 20, y: SHOE_MOUTH.y + 12 } }), 0.2);

      if (isPlayer) {
        // 3a. Trượt lá bài tới giữa bàn, tay trái đón.
        lookAt(HANDOFF);
        await step(() => ({ lean: 0, handR: HANDOFF, handL: { x: HANDOFF.x - 26, y: HANDOFF.y + 4 } }), 0.4);
        await step(setCard(id, { holder: 'L' }), 0.12, 30);
        // 4a. Tay trái trượt lá bài vào ô Nhà Con, tay phải lui về.
        lookAt(target);
        await step((s) => ({ ...setCard(id, { holder: 'slot' })(s), lean: target.x < 180 ? -24 : -12, handL: { x: target.x, y: target.y - 4 }, handR: REST_R }), 0.4);
      } else {
        // 3b. Tay phải trượt thẳng lá bài vào ô Nhà Cái.
        lookAt(target);
        await step((s) => ({ ...setCard(id, { holder: 'slot' })(s), lean: target.x > 460 ? 24 : 14, handR: { x: target.x, y: target.y - 4 } }), 0.46);
      }

      // 5. Lật ngửa: ngón tay luồn mép dưới, lật lá bài lên.
      const move = (p: Pt): Partial<Scene> => (isPlayer ? { handL: p } : { handR: p });
      await step(() => move({ x: target.x + (isPlayer ? -8 : 8), y: target.y + 30 }), 0.18, 0);
      setScene((s) => ({ ...s, ...setCard(id, { faceUp: true })(s) }));
      await step(() => move({ x: target.x + (isPlayer ? -4 : 4), y: target.y - 26 }), 0.26, 180);
      // 6. Rút tay khỏi lá bài để lộ mặt bài.
      await step(() => move(isPlayer ? { x: target.x + 34, y: target.y - 50 } : { x: target.x - 34, y: target.y - 50 }), 0.22, 120);
    },
    [step]
  );

  const restHands = useCallback(() => step(() => ({ lean: 0, open: false, handL: REST_L, handR: REST_R }), 0.32), [step]);

  /** Thu bài: gom mỗi bên thành chồng, tay trái bỏ vào khay bên trái. */
  const collectCards = useCallback(async () => {
    lookAt({ x: 320, y: CARD_Y });
    await step(() => ({ open: false, lean: 0, handL: { x: SLOTS.P2.x, y: CARD_Y - 4 }, handR: { x: SLOTS.B2.x, y: CARD_Y - 4 } }), 0.4);
    await step(
      (s) => {
        const p = s.cards.filter((c) => c.slot[0] === 'P');
        const b = s.cards.filter((c) => c.slot[0] === 'B');
        return {
          cards: s.cards.map((c) => {
            const group = c.slot[0] === 'P' ? p : b;
            return { ...c, holder: (c.slot[0] === 'P' ? 'L' : 'R') as Holder, stack: group.findIndex((g) => g.id === c.id) };
          }),
          handL: { x: SLOTS.P2.x + 14, y: CARD_Y - 8 },
          handR: { x: SLOTS.B2.x - 14, y: CARD_Y - 8 },
        };
      },
      0.28
    );
    lookAt(TRAY);
    await step(() => ({ lean: -26, handL: { x: TRAY.x + 10, y: TRAY.y + 6 }, handR: { x: HANDOFF.x + 30, y: HANDOFF.y } }), 0.46);
    await step((s) => ({ cards: s.cards.map((c) => (c.holder === 'L' ? { ...c, holder: 'tray' as Holder, gone: true } : c)) }), 0.2);
    lookAt(HANDOFF);
    await step(() => ({ lean: -4, handL: { x: HANDOFF.x - 24, y: HANDOFF.y + 2 }, handR: HANDOFF }), 0.38);
    await step((s) => ({ cards: s.cards.map((c) => (c.holder === 'R' ? { ...c, holder: 'L' as Holder } : c)), handR: REST_R }), 0.2);
    lookAt(TRAY);
    await step(() => ({ lean: -26, handL: { x: TRAY.x + 10, y: TRAY.y + 6 } }), 0.42);
    await step((s) => ({ cards: s.cards.map((c) => ({ ...c, holder: 'tray' as Holder, gone: true })) }), 0.2);
    lookAt({ x: 320, y: 220 });
    await restHands();
    setScene((s) => ({ ...s, cards: [] }));
  }, [step, restHands]);

  // --- Kịch bản một ván -----------------------------------------------------

  const runRound = useCallback(
    async (o: RoundOutcome) => {
      const [p1, p2, p3] = o.player;
      const [b1, b2, b3] = o.banker;
      say('Hết thời gian đặt cược. Bắt đầu chia bài!');
      await sleep(600 * k);

      await dealAndReveal(1, p1, 'P1');
      await dealAndReveal(2, b1, 'B1');
      await dealAndReveal(3, p2, 'P2');
      await dealAndReveal(4, b2, 'B2');
      const pTwo = (p1.value + p2.value) % 10;
      const bTwo = (b1.value + b2.value) % 10;
      say(`Nhà Con ${pTwo}, Nhà Cái ${bTwo}.`);
      await restHands();
      await sleep(350 * k);

      if (!p3 && !b3 && (pTwo >= 8 || bTwo >= 8)) {
        say('Bài tự nhiên! Không rút thêm.');
        await sleep(600 * k);
      }
      if (p3) {
        say('Nhà Con rút lá thứ ba.');
        await dealAndReveal(5, p3, 'P3');
        say(`Nhà Con ${o.playerScore} điểm.`);
      }
      if (b3) {
        say('Nhà Cái rút lá thứ ba.');
        await dealAndReveal(6, b3, 'B3');
        say(`Nhà Cái ${o.bankerScore} điểm.`);
      }

      // Kết quả: hai bàn tay xòe trên mặt bàn, camera zoom cận bài.
      lookAt({ x: 320, y: CARD_Y });
      await step(() => ({ lean: 0, open: true, handL: { x: 236, y: 214 }, handR: { x: 404, y: 214 } }), 0.45);
      setWinner(o.result);
      setZoom(true);
      say(o.result === 'TIE' ? `Hòa ${o.playerScore} – ${o.bankerScore}!` : o.result === 'PLAYER' ? `Nhà Con thắng ${o.playerScore} – ${o.bankerScore}!` : `Nhà Cái thắng ${o.bankerScore} – ${o.playerScore}!`);
      await sleep(900);
      // Hai tay khẽ trượt về phía bên thắng.
      const toward = o.result === 'PLAYER' ? -24 : o.result === 'BANKER' ? 24 : 0;
      await step((s) => ({ handL: { x: s.handL.x + toward, y: 218 }, handR: { x: s.handR.x + toward, y: 218 } }), 0.6);
    },
    [dealAndReveal, restHands, say, step, k]
  );

  // --- Đặt cược & bắt đầu ván -------------------------------------------------

  const addBet = (side: Side) => {
    if (phase !== 'betting') return;
    setError('');
    const next = bets[side] + chip;
    if (next > table.max) return setError(`Cược tối đa mỗi cửa tại bàn này là ${money(table.max)}.`);
    if (totalBet + chip > balance) return setError('Số dư không đủ.');
    setBets((b) => ({ ...b, [side]: next }));
  };

  const clearBets = () => phase === 'betting' && setBets({ PLAYER: 0, BANKER: 0, TIE: 0 });

  const startRound = async () => {
    if (phase !== 'betting' || totalBet <= 0) return;
    if (totalBet < table.min) return setError(`Tổng cược tối thiểu tại bàn này là ${money(table.min)}.`);
    if (token && !isOnline) return setError('Mất kết nối máy chủ, vui lòng thử lại.');
    setError('');
    setPhase('dealing');
    setWinner(null);
    setPayout(null);

    let outcome: RoundOutcome;
    try {
      if (token) {
        setBalanceFromGame((prev) => prev - totalBet);
        const res = await gameApi.baccarat(bets);
        outcome = {
          player: res.playerCards.map(cardFromValue),
          banker: res.bankerCards.map(cardFromValue),
          playerScore: res.playerScore,
          bankerScore: res.bankerScore,
          result: (res.result as Side) || 'TIE',
          winAmount: res.winAmount,
          serverBalance: res.balance,
        };
      } else {
        updateStoreBalance(-totalBet);
        outcome = playLocalRound(bets);
      }
    } catch (e) {
      if (token) void syncBalance();
      setError((e as Error).message || 'Không thể bắt đầu ván.');
      setPhase('betting');
      return;
    }

    try {
      await runRound(outcome);
      if (token) {
        if (typeof outcome.serverBalance === 'number') setBalanceFromGame(outcome.serverBalance);
        void syncBalance();
      } else if (outcome.winAmount > 0) {
        updateStoreBalance(outcome.winAmount);
      }
      setPayout(outcome.winAmount - totalBet);
      if (outcome.winAmount > 0) setLastWin(outcome.winAmount);
      onResult(outcome.result);
      setPhase('result');
      await sleep(2000);
      if (!alive.current) return;
      setZoom(false);
      await sleep(700);
      say('Thu bài, chuẩn bị ván mới.');
      setWinner(null);
      setPayout(null);
      await collectCards();
      setBets({ PLAYER: 0, BANKER: 0, TIE: 0 });
      setPhase('betting');
      say('Mời quý khách đặt cược!');
    } catch {
      // Rời bàn giữa ván: kết quả đã được ghi nhận, chỉ dừng hoạt cảnh.
      if (alive.current && token) void syncBalance();
    }
  };

  const confirmLeave = () => phase !== 'dealing' || window.confirm('Ván đang chia. Rời bàn? (kết quả ván vẫn được tính)');

  const status =
    phase === 'betting'
      ? totalBet > 0
        ? 'Sẵn sàng — bấm Chia bài'
        : 'Mời đặt cược'
      : !winner
        ? 'Đang chia bài'
        : winner === 'PLAYER'
          ? 'Nhà Con thắng'
          : winner === 'BANKER'
            ? 'Nhà Cái thắng'
            : 'Hòa';

  return (
    <div className="relative flex min-h-screen w-full flex-col bg-[#0c0a08] text-slate-100 max-w-md lg:max-w-5xl mx-auto font-sans select-none">
      {/* Khung hình bàn chơi */}
      <div className="relative w-full aspect-video overflow-hidden bg-black">
        <motion.div
          className="absolute inset-0"
          initial={false}
          animate={{ scale: zoom ? ZOOM : 1, y: zoom ? '-8%' : '0%' }}
          transition={{ duration: 0.9, ease: 'easeInOut' }}
          style={{ transformOrigin: `50% ${(CARD_Y / H) * 100}%` }}
        >
          <TableScene table={table} scene={scene} gaze={gaze} talking={talking} />
        </motion.div>

        {/* Thanh trên */}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between p-2 bg-gradient-to-b from-black/70 to-transparent">
          <button onClick={() => confirmLeave() && onLobby()} className="flex size-8 items-center justify-center rounded-full bg-black/50 text-white border border-white/20" aria-label="Về sảnh">
            <ArrowLeft size={18} />
          </button>
          <div className="flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider">
            <span className="size-1.5 rounded-full bg-red-500 animate-pulse" />
            {table.name} · {money(table.min)}–{money(table.max)}
            {!token && <span className="text-yellow-300">· Chơi thử</span>}
          </div>
        </div>

        {/* Lời dealer */}
        <AnimatePresence mode="wait">
          {!zoom && (
            <motion.div
              key={message}
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="absolute left-2 top-11 max-w-[55%] rounded-lg bg-black/60 px-2 py-1 text-[10px] leading-snug text-white/95"
            >
              <span className="font-bold text-yellow-300">{table.dealer}: </span>
              {message}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Băng kết quả khi zoom */}
        <AnimatePresence>
          {zoom && winner && (
            <motion.div
              initial={{ scaleX: 0, opacity: 0 }}
              animate={{ scaleX: 1, opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4, delay: 0.5 }}
              className="absolute left-[27%] right-[27%] top-[47%] py-1.5 text-center font-semibold tracking-[0.15em] text-white text-sm lg:text-xl shadow-xl"
              style={{
                background:
                  winner === 'PLAYER'
                    ? 'linear-gradient(90deg, transparent, #1d4ed8 15%, #2563eb 50%, #1d4ed8 85%, transparent)'
                    : winner === 'BANKER'
                      ? 'linear-gradient(90deg, transparent, #b91c1c 15%, #dc2626 50%, #b91c1c 85%, transparent)'
                      : 'linear-gradient(90deg, transparent, #15803d 15%, #16a34a 50%, #15803d 85%, transparent)',
              }}
            >
              {winner === 'PLAYER' ? 'NHÀ CON' : winner === 'BANKER' ? 'NHÀ CÁI' : 'HÒA'}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {payout !== null && (
            <motion.div
              initial={{ y: 10, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ opacity: 0 }}
              className={`absolute right-2 top-11 rounded-lg px-3 py-1 text-sm font-black ${payout > 0 ? 'bg-yellow-400 text-black' : payout === 0 ? 'bg-slate-700 text-white' : 'bg-black/70 text-red-300'}`}
            >
              {payout > 0 ? `THẮNG ${money(payout)}` : payout === 0 ? 'HÒA VỐN' : `-${money(Math.abs(payout))}`}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Bảng điều khiển */}
      <div className="flex-1 bg-gradient-to-b from-[#1b1611] to-[#0c0a08] lg:grid lg:grid-cols-[1fr_1.5fr_1fr] lg:gap-2 lg:p-2">
        <div className="hidden lg:block h-36">
          <BeadRoad history={history} />
        </div>

        <div className="flex flex-col">
          <div className="mx-auto w-[70%] rounded-b-lg bg-black/60 py-1 text-center text-[11px] font-bold uppercase tracking-[0.2em] text-yellow-300">{status}</div>
          <BetPanel bets={bets} onBet={addBet} disabled={phase !== 'betting'} revealed={revealed} winner={winner} />

          <div className="flex items-center gap-2 px-3 pt-2 overflow-x-auto no-scrollbar">
            {CHIPS.map((c) => (
              <button
                key={c}
                onClick={() => setChip(c)}
                className={`shrink-0 size-10 rounded-full border-[3px] border-dashed text-[10px] font-black transition-transform ${
                  chip === c ? 'scale-110 border-white bg-yellow-500 text-black shadow-[0_0_12px_rgba(250,204,21,0.6)]' : 'border-white/50 bg-[#7f1d1d] text-white'
                }`}
              >
                {c >= 1000 ? `${c / 1000}K` : c}
              </button>
            ))}
            <button
              onClick={clearBets}
              disabled={phase !== 'betting' || totalBet === 0}
              className="ml-auto size-10 shrink-0 flex items-center justify-center rounded-full border border-white/20 bg-white/5 disabled:opacity-30"
              aria-label="Xóa cược"
            >
              <Trash2 size={16} />
            </button>
          </div>
          {error && <div className="mx-3 mt-2 rounded-md bg-red-950/70 border border-red-500/40 px-3 py-1 text-xs text-red-200">{error}</div>}
          <div className="px-3 pt-2">
            <button
              onClick={startRound}
              disabled={phase !== 'betting' || totalBet === 0}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-gradient-to-b from-yellow-300 to-yellow-600 text-black py-2.5 text-sm font-black uppercase tracking-wider disabled:opacity-40"
            >
              <Play size={15} />
              {phase === 'betting' ? `Chia bài · ${money(totalBet)}` : phase === 'dealing' ? 'Đang chia bài…' : 'Kết thúc ván'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-3 lg:block lg:p-0 lg:h-36">
          <div className="h-28 lg:hidden">
            <BeadRoad history={history} />
          </div>
          <div className="h-28 lg:h-full">
            <BigRoad history={history} />
          </div>
        </div>
      </div>

      {/* Thanh dưới */}
      <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-white/10 bg-black/90 px-3 py-2">
        <div className="flex gap-4 text-[10px] uppercase text-white/60">
          <div>
            Số dư
            <div className="flex items-center gap-1 text-sm font-bold normal-case text-yellow-400 tabular-nums">
              {token && !isOnline && <WifiOff size={12} className="text-red-400" />}
              {money(balance)}
            </div>
          </div>
          <div>
            Thắng gần nhất
            <div className="text-sm font-bold text-yellow-400 tabular-nums">{money(lastWin)}</div>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setShowTables(true)} className="flex items-center gap-1 rounded-full border border-white/20 bg-white/5 px-3 py-1.5 text-xs font-bold">
            <Plus size={14} /> Bàn
          </button>
          <button onClick={() => confirmLeave() && onLobby()} className="flex items-center gap-1 rounded-full border border-white/20 bg-white/5 px-3 py-1.5 text-xs font-bold">
            <ChevronRight size={14} className="text-teal-400" /> Sảnh
          </button>
        </div>
      </div>

      {/* Đổi bàn */}
      <AnimatePresence>
        {showTables && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-end justify-center bg-black/60" onClick={() => setShowTables(false)}>
            <motion.div initial={{ y: 200 }} animate={{ y: 0 }} exit={{ y: 200 }} className="w-full max-w-md rounded-t-2xl bg-[#17130e] p-4 border-t border-yellow-600/40" onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 text-xs font-black uppercase tracking-widest text-yellow-400">Chuyển bàn</div>
              {TABLES.map((t) => (
                <button
                  key={t.id}
                  disabled={t.id === table.id}
                  onClick={() => confirmLeave() && onSwitch(t.id)}
                  className="mb-2 flex w-full items-center justify-between rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-left text-sm disabled:opacity-50"
                >
                  <span>
                    <span className="font-bold">{t.name}</span> <span className="text-white/50">· {t.dealer}</span>
                  </span>
                  <span className="text-xs text-white/60">{t.id === table.id ? 'Đang ngồi' : `${money(t.min)}–${money(t.max)}`}</span>
                </button>
              ))}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bảng cược hình vòm
// ---------------------------------------------------------------------------

function MiniCard({ c }: { c: Card; key?: React.Key }) {
  const red = c.suit === '♥' || c.suit === '♦';
  return (
    <motion.span
      initial={{ scale: 0.4, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      className={`flex h-7 w-5 flex-col items-center justify-center rounded-[3px] bg-white text-[9px] font-black leading-none shadow ${red ? 'text-red-600' : 'text-slate-900'}`}
    >
      {c.rank}
      <span>{c.suit}</span>
    </motion.span>
  );
}

function BetPanel({
  bets,
  onBet,
  disabled,
  revealed,
  winner,
}: {
  bets: Record<Side, number>;
  onBet: (s: Side) => void;
  disabled: boolean;
  revealed: { P: Card[]; B: Card[]; pScore: number | null; bScore: number | null };
  winner: Side | null;
}) {
  const glow = (s: Side) => (winner === s ? 'brightness-125 ring-2 ring-inset ring-yellow-300' : '');
  const chipTag = (n: number) => (n > 0 ? <span className="absolute top-1 rounded-full bg-yellow-400 px-1.5 text-[10px] font-black text-black shadow">{money(n)}</span> : null);
  return (
    <div className="relative mx-2 mt-1 flex h-[118px] overflow-hidden rounded-b-[60px] rounded-t-lg border border-white/10">
      <button
        disabled={disabled}
        onClick={() => onBet('PLAYER')}
        className={`relative flex flex-1 flex-col items-center justify-end pb-2 pr-3 bg-gradient-to-b from-[#1e40af] to-[#172554] transition ${glow('PLAYER')} enabled:active:brightness-125`}
      >
        {chipTag(bets.PLAYER)}
        <span className="absolute right-5 top-2 text-2xl font-light text-white tabular-nums">{revealed.pScore ?? ''}</span>
        <div className="mb-1 flex h-7 gap-0.5">
          {revealed.P.map((c, i) => (
            <MiniCard key={i} c={c} />
          ))}
        </div>
        <span className="font-serif text-sm tracking-wider text-white">NHÀ CON</span>
        <span className="text-[9px] text-white/60">1 : 1</span>
      </button>
      <button
        disabled={disabled}
        onClick={() => onBet('TIE')}
        className={`relative z-10 -mx-3 flex w-[26%] flex-col items-center justify-end rounded-t-[40px] pb-3 bg-gradient-to-b from-[#16a34a] to-[#14532d] shadow-[0_0_18px_rgba(0,0,0,0.6)] transition ${glow('TIE')} enabled:active:brightness-125`}
      >
        {chipTag(bets.TIE)}
        <span className="font-serif text-sm tracking-wider text-white">HÒA</span>
        <span className="text-[9px] text-white/70">8 : 1</span>
      </button>
      <button
        disabled={disabled}
        onClick={() => onBet('BANKER')}
        className={`relative flex flex-1 flex-col items-center justify-end pb-2 pl-3 bg-gradient-to-b from-[#b91c1c] to-[#450a0a] transition ${glow('BANKER')} enabled:active:brightness-125`}
      >
        {chipTag(bets.BANKER)}
        <span className="absolute left-5 top-2 text-2xl font-light text-white tabular-nums">{revealed.bScore ?? ''}</span>
        <div className="mb-1 flex h-7 gap-0.5">
          {revealed.B.map((c, i) => (
            <MiniCard key={i} c={c} />
          ))}
        </div>
        <span className="font-serif text-sm tracking-wider text-white">NHÀ CÁI</span>
        <span className="text-[9px] text-white/60">1 : 0.95</span>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vẽ khung hình: phông nền, dealer, nỉ bàn, cánh tay, lá bài
// ---------------------------------------------------------------------------

function StaticBackdrop({ table }: { table: TableConfig }) {
  const id = `wall-${table.id}`;
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#140d06" />
          <stop offset="45%" stopColor="#3a2610" />
          <stop offset="100%" stopColor="#1a0f08" />
        </linearGradient>
        <pattern id={`${id}-lattice`} width="18" height="18" patternUnits="userSpaceOnUse">
          <path d="M9 0 L18 9 L9 18 L0 9 Z" fill="none" stroke="#d4a64a" strokeOpacity={0.35} strokeWidth={1} />
          <circle cx={9} cy={9} r={1.4} fill="#f5d27a" fillOpacity={0.5} />
        </pattern>
      </defs>
      <rect width={W} height={H} fill={`url(#${id})`} />
      {/* Vách trang trí phía sau dealer */}
      <rect x={160} y={0} width={320} height={230} fill={`url(#${id}-lattice)`} opacity={0.9} />
      {/* Rèm hai bên */}
      <path d="M120 0 Q100 110 130 230 L0 230 L0 0 Z" fill="#3b1410" opacity={0.85} />
      <path d="M520 0 Q540 110 510 230 L640 230 L640 0 Z" fill="#3b1410" opacity={0.85} />
      {/* Bàn khác phía sau (mờ) */}
      <ellipse cx={92} cy={150} rx={62} ry={9} fill="#a77d2c" opacity={0.45} />
      <rect x={40} y={150} width={104} height={44} fill="#3a2a10" opacity={0.45} />
      {[60, 200, 440, 580].map((x, i) => (
        <circle key={x} cx={x} cy={18} r={3} fill="#fde68a" opacity={0.6}>
          <animate attributeName="opacity" values="0.3;0.9;0.3" dur={`${2 + i * 0.4}s`} repeatCount="indefinite" />
        </circle>
      ))}
    </>
  );
}

function Felt({ table }: { table: TableConfig }) {
  const id = `felt-${table.id}`;
  const shape = `M-10 ${H} L-10 214 Q320 192 650 214 L650 ${H} Z`;
  return (
    <>
      <defs>
        <radialGradient id={id} cx="50%" cy="20%" r="90%">
          <stop offset="0%" stopColor={table.felt} />
          <stop offset="100%" stopColor={table.feltDark} />
        </radialGradient>
        <pattern id={`${id}-rings`} width="44" height="44" patternUnits="userSpaceOnUse">
          <circle cx={22} cy={22} r={22} fill="none" stroke="#fff" strokeOpacity={0.07} strokeWidth={1} />
          <circle cx={0} cy={0} r={22} fill="none" stroke="#fff" strokeOpacity={0.07} strokeWidth={1} />
          <circle cx={44} cy={44} r={22} fill="none" stroke="#fff" strokeOpacity={0.07} strokeWidth={1} />
        </pattern>
      </defs>
      <path d={shape} fill={`url(#${id})`} />
      <path d={shape} fill={`url(#${id}-rings)`} />
      <path d="M-10 214 Q320 192 650 214" fill="none" stroke="#000" strokeOpacity={0.35} strokeWidth={6} />
      <path d="M-10 211 Q320 189 650 211" fill="none" stroke="#f5d27a" strokeOpacity={0.5} strokeWidth={1.5} />
      <text x={210} y={242} textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontSize={22} letterSpacing={3} fill="#fff" opacity={0.55}>
        NHÀ CON
      </text>
      <text x={430} y={242} textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontSize={22} letterSpacing={3} fill="#fff" opacity={0.55}>
        NHÀ CÁI
      </text>
      {/* Khay bài bỏ (trong suốt) */}
      <g transform={`rotate(-10 ${TRAY.x} ${TRAY.y})`}>
        <rect x={TRAY.x - 34} y={TRAY.y - 26} width={68} height={44} rx={4} fill="#e2e8f0" fillOpacity={0.18} stroke="#fff" strokeOpacity={0.5} />
        <rect x={TRAY.x - 30} y={TRAY.y - 10} width={60} height={26} rx={3} fill="#fff" fillOpacity={0.12} />
      </g>
      {/* Hộp shoe (trong suốt) chứa bài mặt sau đỏ */}
      <g transform={`rotate(8 ${SHOE.x} ${SHOE.y})`}>
        <rect x={SHOE.x - 30} y={SHOE.y - 34} width={74} height={50} rx={4} fill="#e2e8f0" fillOpacity={0.15} stroke="#fff" strokeOpacity={0.55} />
        <rect x={SHOE.x - 18} y={SHOE.y - 22} width={56} height={32} rx={2} fill="#b91c1c" />
        <rect x={SHOE.x - 18} y={SHOE.y - 22} width={56} height={32} rx={2} fill="none" stroke="#fff" strokeOpacity={0.7} strokeDasharray="1 1.5" />
        <rect x={SHOE.x - 36} y={SHOE.y + 6} width={14} height={14} rx={2} fill="#111" stroke="#ef4444" strokeOpacity={0.6} />
      </g>
    </>
  );
}

function TableScene({ table, scene, gaze, talking }: { table: TableConfig; scene: Scene; gaze: Pt; talking: boolean }) {
  const t = { duration: scene.dur, ease: 'easeInOut' as const };
  const sL = { x: SHOULDER_L.x + scene.lean, y: SHOULDER_L.y };
  const sR = { x: SHOULDER_R.x + scene.lean, y: SHOULDER_R.y };
  const arms = [armGeometry(sL, scene.handL, 'L'), armGeometry(sR, scene.handR, 'R')];

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
        <StaticBackdrop table={table} />
        <motion.g initial={false} animate={{ x: scene.lean }} transition={t}>
          <DealerFigure table={table} gaze={gaze} talking={talking} />
        </motion.g>
        <Felt table={table} />
        {arms.map((a, i) => (
          <g key={i}>
            <motion.path initial={false} animate={{ d: a.arm }} transition={t} fill="none" stroke={table.outfitStyle === 'vest' ? table.outfit : table.skin} strokeWidth={17} strokeLinecap="round" strokeLinejoin="round" />
            <motion.path initial={false} animate={{ d: a.arm }} transition={t} fill="none" stroke="#000" strokeOpacity={0.1} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
            {table.outfitStyle === 'dress' ? (
              <motion.path initial={false} animate={{ d: a.shortSleeve }} transition={t} fill="none" stroke={table.outfit} strokeWidth={21} strokeLinecap="round" />
            ) : (
              <motion.path initial={false} animate={{ d: a.cuff }} transition={t} fill="none" stroke="#f8fafc" strokeWidth={18} />
            )}
          </g>
        ))}
      </svg>

      <div className="absolute inset-0 pointer-events-none">
        {scene.cards.map((c) => (
          <SceneCard key={c.id} c={c} scene={scene} />
        ))}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full pointer-events-none">
        <motion.g initial={false} animate={{ x: scene.handL.x, y: scene.handL.y }} transition={t}>
          <HandShape p={{ x: 0, y: 0 }} side="L" skin={table.skin} open={scene.open} />
        </motion.g>
        <motion.g initial={false} animate={{ x: scene.handR.x, y: scene.handR.y }} transition={t}>
          <HandShape p={{ x: 0, y: 0 }} side="R" skin={table.skin} open={scene.open} />
        </motion.g>
      </svg>
    </>
  );
}

function ArmStatic({ a, table }: { a: ReturnType<typeof armGeometry>; table: TableConfig }) {
  return (
    <g>
      <path d={a.arm} fill="none" stroke={table.outfitStyle === 'vest' ? table.outfit : table.skin} strokeWidth={17} strokeLinecap="round" strokeLinejoin="round" />
      {table.outfitStyle === 'dress' ? (
        <path d={a.shortSleeve} fill="none" stroke={table.outfit} strokeWidth={21} strokeLinecap="round" />
      ) : (
        <path d={a.cuff} fill="none" stroke="#f8fafc" strokeWidth={18} />
      )}
    </g>
  );
}

/** Bàn tay nhìn từ trên xuống: ngón hướng về phía người chơi; `open` = xòe phẳng. */
function HandShape({ p, side, skin, open }: { p: Pt; side: 'L' | 'R'; skin: string; open: boolean }) {
  const dir = side === 'L' ? 1 : -1;
  const spread = open ? 1.5 : 1;
  const len = open ? 12 : 8;
  return (
    <g transform={`translate(${p.x} ${p.y})`}>
      {[-6, -2, 2, 6].map((fx, i) => (
        <rect
          key={i}
          x={fx * spread - 1.9}
          y={2}
          width={3.8}
          height={len - Math.abs(i - 1.5) * 1.2}
          rx={1.9}
          fill={skin}
          stroke="#00000026"
          strokeWidth={0.5}
          transform={`rotate(${fx * (open ? 2.5 : 1)} ${fx * spread} 2)`}
        />
      ))}
      <ellipse cx={0} cy={0} rx={10.5} ry={8} fill={skin} stroke="#00000026" strokeWidth={0.6} />
      <ellipse cx={9.5 * dir} cy={3} rx={2.4} ry={open ? 6 : 4.5} fill={skin} stroke="#00000026" strokeWidth={0.5} transform={`rotate(${-35 * dir} ${9.5 * dir} 3)`} />
      <path d="M-6 -1 Q0 -3 6 -1" stroke="#00000018" strokeWidth={0.8} fill="none" />
    </g>
  );
}

function SceneCard({ c, scene }: { c: TableCard; scene: Scene; key?: React.Key }) {
  let pos: Pt;
  let rot = 0;
  if (c.holder === 'L' || c.holder === 'R') {
    const h = c.holder === 'L' ? scene.handL : scene.handR;
    pos = { x: h.x + c.stack * 2, y: h.y + 14 - c.stack * 1.5 };
    rot = c.holder === 'L' ? -4 : 4;
  } else if (c.holder === 'slot') {
    pos = SLOTS[c.slot];
  } else {
    pos = TRAY;
    rot = -10;
  }
  const red = c.card.suit === '♥' || c.card.suit === '♦';
  const index = (
    <>
      <span>{c.card.rank}</span>
      <span className="text-[0.9em]">{c.card.suit}</span>
    </>
  );
  return (
    <motion.div
      initial={{ left: pctX(SHOE_MOUTH.x), top: pctY(SHOE_MOUTH.y), rotate: 8, opacity: 0 }}
      animate={{ left: pctX(pos.x), top: pctY(pos.y), rotate: rot, opacity: c.gone ? 0 : 1, scale: c.holder === 'tray' ? 0.85 : 1 }}
      transition={{ duration: scene.dur, ease: 'easeInOut' }}
      className="absolute"
      style={{ width: pctX(CARD_W), height: pctY(CARD_H), x: '-50%', y: '-50%', perspective: 700 }}
    >
      {/* Lật theo trục ngang (mép dưới lật lên) như dealer lật bài trên nỉ */}
      <motion.div initial={false} animate={{ rotateX: c.faceUp ? 180 : 0 }} transition={{ duration: 0.42, ease: 'easeInOut' }} className="relative h-full w-full" style={{ transformStyle: 'preserve-3d' }}>
        <div
          className="absolute inset-0 rounded-[5px] border-[3px] border-white shadow-[0_2px_4px_rgba(0,0,0,0.45)]"
          style={{
            backfaceVisibility: 'hidden',
            backgroundImage: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.18) 0 2px, transparent 2px 6px), linear-gradient(135deg, #c81e1e, #5b0b0b)',
          }}
        />
        <div
          className={`absolute inset-0 overflow-hidden rounded-[5px] bg-white shadow-[0_2px_4px_rgba(0,0,0,0.45)] ${red ? 'text-red-600' : 'text-slate-900'}`}
          style={{ backfaceVisibility: 'hidden', transform: 'rotateX(180deg)' }}
        >
          <div className="absolute left-[8%] top-[4%] flex flex-col items-center leading-none font-black text-[clamp(9px,3.4vw,26px)]">{index}</div>
          <div className="absolute right-[8%] bottom-[4%] flex rotate-180 flex-col items-center leading-none font-black text-[clamp(9px,3.4vw,26px)]">{index}</div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function DealerFigure({ table, gaze, talking }: { table: TableConfig; gaze: Pt; talking: boolean }) {
  const cx = 320;
  return (
    <g>
      {table.hairStyle === 'long' && <path d={`M${cx - 30} 92 Q${cx - 36} 160 ${cx - 46} 190 L${cx + 46} 190 Q${cx + 36} 160 ${cx + 30} 92 Z`} fill={table.hair} />}
      {/* Cổ */}
      <path d={`M${cx - 10} 116 L${cx - 11} 146 L${cx + 11} 146 L${cx + 10} 116 Z`} fill={table.skin} />
      <path d={`M${cx - 10} 132 Q${cx} 138 ${cx + 10} 132`} stroke="#00000020" fill="none" />
      {/* Thân */}
      {table.outfitStyle === 'dress' ? (
        <>
          <path
            d={`M${cx - 76} 230 Q${cx - 74} 166 ${cx - 50} 152 Q${cx - 30} 144 ${cx - 16} 144 Q${cx} 158 ${cx + 16} 144 Q${cx + 30} 144 ${cx + 50} 152 Q${cx + 74} 166 ${cx + 76} 230 Z`}
            fill={table.outfit}
          />
          <path d={`M${cx - 16} 144 Q${cx} 158 ${cx + 16} 144`} fill="none" stroke="#000" strokeOpacity={0.25} strokeWidth={1.2} />
          <path d={`M${cx - 30} 176 Q${cx} 190 ${cx + 30} 176 M${cx - 34} 196 Q${cx} 210 ${cx + 34} 196`} fill="none" stroke="#000" strokeOpacity={0.15} strokeWidth={1.5} />
        </>
      ) : (
        <>
          <path d={`M${cx - 78} 230 Q${cx - 76} 166 ${cx - 50} 152 L${cx + 50} 152 Q${cx + 76} 166 ${cx + 78} 230 Z`} fill={table.outfit} />
          <path d={`M${cx - 14} 144 L${cx} 190 L${cx + 14} 144 Z`} fill="#f8fafc" />
          <path d={`M${cx - 5} 148 L${cx} 152 L${cx + 5} 148 L${cx + 5} 156 L${cx} 152 L${cx - 5} 156 Z`} fill="#111" />
          <path d={`M${cx - 40} 152 L${cx} 214 M${cx + 40} 152 L${cx} 214`} stroke="#000" strokeOpacity={0.35} strokeWidth={1.5} fill="none" />
        </>
      )}
      <rect x={cx + 26} y={174} width={24} height={8} rx={2} fill="#d4af37" />
      <text x={cx + 38} y={180.5} textAnchor="middle" fontSize={5.5} fontWeight={800} fill="#111">
        {table.dealer.toUpperCase()}
      </text>
      <g style={{ transform: `rotate(${gaze.x * 6}deg)`, transformOrigin: `${cx}px 120px`, transformBox: 'view-box', transition: 'transform 0.35s ease-in-out' }}>
        <DealerHead table={table} gaze={gaze} talking={talking} />
      </g>
    </g>
  );
}

function DealerHead({ table, gaze, talking }: { table: TableConfig; gaze: Pt; talking: boolean }) {
  const cx = 320;
  const cy = 92;
  const px = gaze.x * 2.2;
  const py = gaze.y * 1.4;
  const brow = table.hairStyle === 'long' ? '#5b3a1e' : table.hair;
  return (
    <g>
      {table.hairStyle === 'bun' && <circle cx={cx} cy={cy - 34} r={12} fill={table.hair} />}
      <ellipse cx={cx} cy={cy} rx={23} ry={29} fill={table.skin} />
      <ellipse cx={cx - 23} cy={cy + 2} rx={3.5} ry={6} fill={table.skin} />
      <ellipse cx={cx + 23} cy={cy + 2} rx={3.5} ry={6} fill={table.skin} />
      {table.hairStyle === 'short' ? (
        <path
          d={`M${cx - 24} ${cy - 4} Q${cx - 25} ${cy - 34} ${cx} ${cy - 34} Q${cx + 26} ${cy - 34} ${cx + 24} ${cy - 4} Q${cx + 20} ${cy - 20} ${cx + 8} ${cy - 21} Q${cx - 6} ${cy - 17} ${cx - 18} ${cy - 20} Q${cx - 23} ${cy - 14} ${cx - 24} ${cy - 4} Z`}
          fill={table.hair}
        />
      ) : (
        <path
          d={`M${cx - 26} ${cy + 18} Q${cx - 30} ${cy - 36} ${cx} ${cy - 34} Q${cx + 30} ${cy - 36} ${cx + 26} ${cy + 18} Q${cx + 22} ${cy - 14} ${cx + 6} ${cy - 22} Q${cx - 2} ${cy - 10} ${cx - 20} ${cy - 12} Q${cx - 24} ${cy} ${cx - 26} ${cy + 18} Z`}
          fill={table.hair}
        />
      )}
      <path d={`M${cx - 15} ${cy - 9} Q${cx - 9} ${cy - 12} ${cx - 4} ${cy - 9} M${cx + 4} ${cy - 9} Q${cx + 9} ${cy - 12} ${cx + 15} ${cy - 9}`} stroke={brow} strokeWidth={1.6} fill="none" strokeLinecap="round" />
      {/* Mắt: nhìn theo lá bài; chớp mắt định kỳ */}
      <ellipse cx={cx - 9} cy={cy - 2} rx={4} ry={2.6} fill="#fff" />
      <ellipse cx={cx + 9} cy={cy - 2} rx={4} ry={2.6} fill="#fff" />
      <circle cx={cx - 9 + px} cy={cy - 2 + py} r={1.9} fill="#2a1a0e" />
      <circle cx={cx + 9 + px} cy={cy - 2 + py} r={1.9} fill="#2a1a0e" />
      <path d={`M${cx - 13.5} ${cy - 3.5} Q${cx - 9} ${cy - 6} ${cx - 4.5} ${cy - 3.5} M${cx + 4.5} ${cy - 3.5} Q${cx + 9} ${cy - 6} ${cx + 13.5} ${cy - 3.5}`} stroke="#1a1008" strokeWidth={1.2} fill="none" />
      <rect x={cx - 15} y={cy - 6} width={30} height={0} fill={table.skin}>
        <animate attributeName="height" values="0;0;6;0" keyTimes="0;0.93;0.965;1" dur="4.2s" repeatCount="indefinite" />
      </rect>
      <path d={`M${cx} ${cy + 1} L${cx - 2.5} ${cy + 10} L${cx + 1.5} ${cy + 10.5}`} stroke="#00000035" strokeWidth={1} fill="none" />
      <ellipse cx={cx - 13} cy={cy + 9} rx={4} ry={2} fill="#f87171" opacity={0.22} />
      <ellipse cx={cx + 13} cy={cy + 9} rx={4} ry={2} fill="#f87171" opacity={0.22} />
      <motion.ellipse
        cx={cx}
        cy={cy + 17}
        rx={5}
        fill="#b4233c"
        initial={false}
        animate={talking ? { ry: [1, 3, 1.2, 2.8, 1] } : { ry: 1.2 }}
        transition={talking ? { duration: 1.1, ease: 'easeInOut' } : { duration: 0.2 }}
      />
    </g>
  );
}
