/**
 * Baccarat — nhiều bàn chơi, mỗi bàn có một người chia bài (dealer) hoạt hình.
 *
 * Mọi chuyển động của dealer (nghiêng người, tay rút bài từ hộp shoe, đặt bài vào ô,
 * lật bài, chỉ bên thắng, thu bài về khay) được điều khiển bởi một kịch bản tuần tự
 * dựng từ đúng các lá bài của ván hiện tại, nên động tác luôn khớp với ván bài:
 *   P1 → B1 → P2 → B2 → lật bài → (lá thứ 3 Nhà Con) → (lá thứ 3 Nhà Cái) → kết quả → thu bài.
 *
 * Đã đăng nhập: kết quả lấy từ server (`/api/games/baccarat`), số dư theo ví thật.
 * Chưa đăng nhập: chơi thử offline với shoe 8 bộ bài và luật rút lá thứ 3 chuẩn.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowLeft, Wallet, Users, Trash2, Play, WifiOff } from 'lucide-react';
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
  uniform: string;
  felt: string;
  feltDark: string;
  min: number;
  max: number;
  /** Hệ số tốc độ động tác của dealer (1 = bình thường). */
  speed: number;
}

const TABLES: TableConfig[] = [
  { id: 'bac01', name: 'Bàn Baccarat 01', dealer: 'Linh', skin: '#f3cba5', hair: '#1c1410', hairStyle: 'long', uniform: '#7f1d1d', felt: '#0f6b45', feltDark: '#073826', min: 10, max: 5000, speed: 1 },
  { id: 'bac02', name: 'Bàn VIP 02', dealer: 'Mai', skin: '#eab792', hair: '#3b2416', hairStyle: 'bun', uniform: '#111827', felt: '#1d4ed8', feltDark: '#0b1f5c', min: 50, max: 20000, speed: 0.9 },
  { id: 'bac03', name: 'Bàn Rồng Vàng 03', dealer: 'Hùng', skin: '#d6a07a', hair: '#0b0b0b', hairStyle: 'short', uniform: '#14532d', felt: '#7c2d12', feltDark: '#3b1306', min: 100, max: 50000, speed: 1.1 },
  { id: 'bac04', name: 'Bàn Kim Cương 04', dealer: 'Vy', skin: '#f6d2b5', hair: '#5b3a1e', hairStyle: 'long', uniform: '#4c1d95', felt: '#155e75', feltDark: '#083344', min: 500, max: 100000, speed: 0.85 },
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
  // Shoe 8 bộ: xác suất mỗi rank như nhau nên rút ngẫu nhiên rank/chất là tương đương.
  const rank = RANKS[rand(13)];
  return { rank, suit: SUITS[rand(4)], value: rankValue(rank) };
}

const score = (cards: Card[]) => cards.reduce((s, c) => s + c.value, 0) % 10;

/** Luật Punto Banco chuẩn cho chế độ chơi thử. */
function playLocalRound(bets: Record<Side, number>): RoundOutcome {
  const player = [drawLocalCard(), drawLocalCard()];
  const banker = [drawLocalCard(), drawLocalCard()];
  // Thứ tự chia thực tế P1 B1 P2 B2 không ảnh hưởng xác suất.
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
// Hình học cảnh bàn (hệ toạ độ 400 x 300)
// ---------------------------------------------------------------------------

type Pt = { x: number; y: number };

const SHOE: Pt = { x: 284, y: 146 };
const TRAY: Pt = { x: 116, y: 146 };
const HANDOFF: Pt = { x: 196, y: 176 };
const REST_L: Pt = { x: 174, y: 162 };
const REST_R: Pt = { x: 226, y: 162 };
const SLOTS: Record<SlotKey, Pt & { rot: number }> = {
  P1: { x: 106, y: 214, rot: 0 },
  P2: { x: 148, y: 214, rot: 0 },
  P3: { x: 60, y: 218, rot: 90 },
  B1: { x: 252, y: 214, rot: 0 },
  B2: { x: 294, y: 214, rot: 0 },
  B3: { x: 340, y: 218, rot: 90 },
};
const ARM = 80; // chiều dài cánh tay trên = cẳng tay
const SHOULDER_Y = 95;

const pctX = (x: number) => `${(x / 400) * 100}%`;
const pctY = (y: number) => `${(y / 300) * 100}%`;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** IK 2 khớp: trả về path vai → khuỷu → bàn tay, khuỷu tay luôn hướng ra ngoài. */
function armGeometry(s: Pt, h: Pt, side: 'L' | 'R') {
  const dx = h.x - s.x;
  const dy = h.y - s.y;
  const d = Math.max(1, Math.min(Math.hypot(dx, dy), ARM * 2 - 0.5));
  const a = Math.acos(Math.min(1, d / (2 * ARM)));
  const base = Math.atan2(dy, dx);
  const ang = base + (side === 'L' ? a : -a);
  const e = { x: s.x + ARM * Math.cos(ang), y: s.y + ARM * Math.sin(ang) };
  const len = Math.hypot(h.x - e.x, h.y - e.y) || 1;
  const cuff = { x: h.x + ((e.x - h.x) / len) * 9, y: h.y + ((e.y - h.y) / len) * 9 };
  return {
    arm: `M${r1(s.x)} ${r1(s.y)} L${r1(e.x)} ${r1(e.y)} L${r1(h.x)} ${r1(h.y)}`,
    cuff: `M${r1(cuff.x)} ${r1(cuff.y)} L${r1(h.x)} ${r1(h.y)}`,
  };
}

// ---------------------------------------------------------------------------
// Trạng thái hoạt cảnh
// ---------------------------------------------------------------------------

type Holder = 'shoe' | 'L' | 'R' | 'slot' | 'tray';

interface TableCard {
  id: number;
  card: Card;
  slot: SlotKey;
  holder: Holder;
  faceUp: boolean;
  stack: number; // vị trí trong chồng bài khi dealer gom bài
  gone: boolean;
}

interface Scene {
  lean: number;
  handL: Pt;
  handR: Pt;
  dur: number;
  cards: TableCard[];
}

const INITIAL_SCENE: Scene = { lean: 0, handL: REST_L, handR: REST_R, dur: 0.4, cards: [] };

const CHIPS = [10, 50, 100, 500, 1000, 5000];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
      const next = { ...prev, [id]: [...(prev[id] || []), r].slice(-60) };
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
        onLeave={() => setTableId(null)}
      />
    );
  }
  return <Lobby onBack={onBack} onSelect={setTableId} history={history} />;
}

function Lobby({ onBack, onSelect, history }: { onBack: () => void; onSelect: (id: string) => void; history: Record<string, Side[]> }) {
  return (
    <div className="relative flex min-h-screen w-full flex-col bg-[#07090d] text-slate-100 max-w-md mx-auto font-sans">
      <div className="sticky top-0 z-20 flex items-center gap-3 p-4 bg-gradient-to-b from-black to-black/70 backdrop-blur border-b border-yellow-500/20">
        <button onClick={onBack} className="flex size-10 items-center justify-center rounded-full bg-black/60 text-yellow-500 border border-yellow-500/30">
          <ArrowLeft size={22} />
        </button>
        <div>
          <h1 className="text-yellow-400 font-black tracking-wider uppercase text-sm">Baccarat</h1>
          <p className="text-[10px] text-white/50 uppercase tracking-widest">Chọn bàn chơi</p>
        </div>
      </div>
      <div className="p-4 grid gap-4">
        {TABLES.map((t) => {
          const h = history[t.id] || [];
          return (
            <button
              key={t.id}
              onClick={() => onSelect(t.id)}
              className="text-left rounded-2xl overflow-hidden border border-yellow-500/25 hover:border-yellow-400/70 transition-colors shadow-[0_6px_24px_rgba(0,0,0,0.5)]"
              style={{ background: `linear-gradient(135deg, ${t.felt} 0%, ${t.feltDark} 100%)` }}
            >
              <div className="flex items-center gap-4 p-4">
                <svg viewBox="160 18 80 80" className="size-16 shrink-0 rounded-full bg-black/40 border-2 border-yellow-500/60">
                  <DealerHead table={t} gaze={0} talking={false} />
                </svg>
                <div className="flex-1 min-w-0">
                  <div className="text-white font-black text-base truncate">{t.name}</div>
                  <div className="text-[11px] text-yellow-200/90 font-semibold">Dealer: {t.dealer}</div>
                  <div className="mt-1 text-[11px] text-white/70">
                    Cược ${t.min.toLocaleString()} – ${t.max.toLocaleString()}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1 text-[10px] text-white/70">
                  <span className="flex items-center gap-1 rounded-full bg-black/40 px-2 py-0.5">
                    <span className="size-1.5 rounded-full bg-green-400 animate-pulse" /> Mở
                  </span>
                  <span className="flex items-center gap-1"><Users size={11} /> {h.length} ván</span>
                </div>
              </div>
              <div className="flex gap-1 px-4 pb-3 overflow-hidden">
                {h.slice(-18).map((r, i) => (
                  <ResultDot key={i} r={r} />
                ))}
                {h.length === 0 && <span className="text-[10px] text-white/50 uppercase tracking-widest">Chưa có ván nào</span>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ResultDot({ r, size = 'sm' }: { r: Side; size?: 'sm' | 'md'; key?: React.Key }) {
  const cls = r === 'PLAYER' ? 'bg-blue-600' : r === 'BANKER' ? 'bg-red-600' : 'bg-green-600';
  const label = r === 'PLAYER' ? 'C' : r === 'BANKER' ? 'N' : 'H';
  const sz = size === 'sm' ? 'size-4 text-[8px]' : 'size-5 text-[9px]';
  return <span className={`${cls} ${sz} shrink-0 rounded-full flex items-center justify-center font-black text-white border border-white/20`}>{label}</span>;
}

// ---------------------------------------------------------------------------
// Bàn chơi
// ---------------------------------------------------------------------------

function BaccaratTable({
  table,
  history,
  onResult,
  onLeave,
}: {
  table: TableConfig;
  history: Side[];
  onResult: (r: Side) => void;
  onLeave: () => void;
  key?: React.Key;
}) {
  const { token } = useAuth();
  const { balance: walletBalance, isOnline, setBalanceFromGame, syncBalance } = useWallet();
  const storeBalance = useStore((s) => s.user.balance);
  const updateStoreBalance = useStore((s) => s.updateBalance);
  const balance = token ? walletBalance : storeBalance;

  const [scene, setScene] = useState<Scene>(INITIAL_SCENE);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  const [phase, setPhase] = useState<'betting' | 'dealing' | 'result'>('betting');
  const [message, setMessage] = useState(`Xin chào, tôi là ${table.dealer}. Mời quý khách đặt cược!`);
  const [talking, setTalking] = useState(false);
  const [gaze, setGaze] = useState(0);
  const [chip, setChip] = useState(CHIPS.find((c) => c >= table.min) ?? table.min);
  const [bets, setBets] = useState<Record<Side, number>>({ PLAYER: 0, BANKER: 0, TIE: 0 });
  const [scores, setScores] = useState<{ P: number | null; B: number | null }>({ P: null, B: null });
  const [winner, setWinner] = useState<Side | null>(null);
  const [payout, setPayout] = useState<number | null>(null);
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

  // --- Các động tác cơ bản -------------------------------------------------

  /** Cập nhật cảnh và chờ đúng thời lượng chuyển động. */
  const step = useCallback(
    async (patch: (s: Scene) => Partial<Scene>, seconds: number, hold = 60) => {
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

  const setCard = (id: number, patch: Partial<TableCard>) => (s: Scene): Partial<Scene> => ({
    cards: s.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)),
  });

  const lookAt = (x: number) => setGaze(Math.max(-1, Math.min(1, (x - 200) / 120)));

  /** Rút một lá từ shoe và đặt úp/ngửa vào ô — tay phải rút, bài Nhà Con được chuyền sang tay trái. */
  const dealCard = useCallback(
    async (id: number, card: Card, slot: SlotKey) => {
      const target = SLOTS[slot];
      const isPlayer = slot[0] === 'P';
      // 1. Tay phải với tới hộp shoe.
      lookAt(SHOE.x);
      await step((s) => ({ lean: 6, handR: { x: SHOE.x - 4, y: SHOE.y + 4 }, handL: REST_L }), 0.34);
      // 2. Lá bài xuất hiện trong tay, kéo ra khỏi shoe.
      setScene((s) => ({ ...s, cards: [...s.cards, { id, card, slot, holder: 'R', faceUp: false, stack: 0, gone: false }] }));
      await step(() => ({ handR: { x: SHOE.x - 10, y: SHOE.y + 14 } }), 0.18);
      if (isPlayer) {
        // 3a. Chuyền bài qua giữa bàn cho tay trái.
        lookAt(HANDOFF.x);
        await step(() => ({ lean: 0, handR: HANDOFF, handL: { x: HANDOFF.x - 6, y: HANDOFF.y + 2 } }), 0.32);
        await step(setCard(id, { holder: 'L' }), 0.01, 40);
        // 4a. Tay trái đặt bài vào ô Nhà Con, tay phải lui về.
        lookAt(target.x);
        await step(
          (s) => ({ ...setCard(id, { holder: 'slot' })(s), lean: -22, handL: { x: target.x, y: target.y }, handR: REST_R }),
          0.38
        );
        await step(() => ({ handL: { x: target.x + 2, y: target.y - 16 } }), 0.14, 0);
      } else {
        // 3b. Tay phải đặt thẳng vào ô Nhà Cái.
        lookAt(target.x);
        await step(
          (s) => ({ ...setCard(id, { holder: 'slot' })(s), lean: target.x > 320 ? 22 : 12, handR: { x: target.x, y: target.y } }),
          0.42
        );
        await step(() => ({ handR: { x: target.x - 2, y: target.y - 16 } }), 0.14, 0);
      }
    },
    [step]
  );

  /** Đưa tay tới lá bài và lật ngửa. */
  const flipCard = useCallback(
    async (id: number, slot: SlotKey) => {
      const p = SLOTS[slot];
      const left = slot[0] === 'P';
      lookAt(p.x);
      const lean = left ? (p.x < 80 ? -22 : -12) : p.x > 320 ? 22 : 12;
      await step(() => (left ? { lean, handL: { x: p.x, y: p.y + 10 } } : { lean, handR: { x: p.x, y: p.y + 10 } }), 0.3);
      setScene((s) => ({ ...s, ...setCard(id, { faceUp: true })(s) }));
      await step(() => (left ? { handL: { x: p.x - 4, y: p.y - 8 } } : { handR: { x: p.x + 4, y: p.y - 8 } }), 0.2, 260);
    },
    [step]
  );

  const restHands = useCallback(() => step(() => ({ lean: 0, handL: REST_L, handR: REST_R }), 0.32), [step]);

  /** Thu bài: hai tay gom bài mỗi bên rồi bỏ vào khay. */
  const collectCards = useCallback(async () => {
    const cards = sceneRef.current.cards;
    const pCards = cards.filter((c) => c.slot[0] === 'P');
    const bCards = cards.filter((c) => c.slot[0] === 'B');
    lookAt(200);
    await step(() => ({ lean: 0, handL: { x: 112, y: 210 }, handR: { x: 288, y: 210 } }), 0.38);
    await step(
      (s) => ({
        cards: s.cards.map((c) => {
          const group = c.slot[0] === 'P' ? pCards : bCards;
          return { ...c, holder: c.slot[0] === 'P' ? 'L' : 'R', stack: group.findIndex((g) => g.id === c.id) };
        }),
        handL: { x: 136, y: 196 },
        handR: { x: 264, y: 196 },
      }),
      0.3
    );
    lookAt(TRAY.x);
    await step((s) => ({ lean: -10, handL: TRAY, handR: { x: 214, y: 176 } }), 0.4);
    await step((s) => ({ cards: s.cards.map((c) => (c.holder === 'L' ? { ...c, holder: 'tray', gone: true } : c)), handL: REST_L }), 0.25);
    await step(() => ({ handR: { x: TRAY.x + 8, y: TRAY.y + 4 } }), 0.42);
    await step((s) => ({ cards: s.cards.map((c) => (c.holder === 'R' ? { ...c, holder: 'tray', gone: true } : c)), handR: REST_R, lean: 0 }), 0.3);
    lookAt(200);
    setScene((s) => ({ ...s, cards: [] }));
  }, [step]);

  // --- Kịch bản một ván, dựng từ chính các lá bài của ván ------------------

  const runRound = useCallback(
    async (o: RoundOutcome) => {
      const [p1, p2, p3] = o.player;
      const [b1, b2, b3] = o.banker;
      say('Hết thời gian đặt cược. Bắt đầu chia bài!');
      await sleep(700 * k);

      await dealCard(1, p1, 'P1');
      await dealCard(2, b1, 'B1');
      await dealCard(3, p2, 'P2');
      await dealCard(4, b2, 'B2');
      await restHands();

      say('Mở bài Nhà Con…');
      await flipCard(1, 'P1');
      await flipCard(3, 'P2');
      const p2Score = (p1.value + p2.value) % 10;
      setScores((s) => ({ ...s, P: p2Score }));
      say(`Nhà Con ${p2Score} điểm.`);
      await sleep(500 * k);

      say('Mở bài Nhà Cái…');
      await flipCard(2, 'B1');
      await flipCard(4, 'B2');
      const b2Score = (b1.value + b2.value) % 10;
      setScores((s) => ({ ...s, B: b2Score }));
      say(`Nhà Cái ${b2Score} điểm.`);
      await sleep(600 * k);

      if (!p3 && !b3 && (p2Score >= 8 || b2Score >= 8)) {
        say('Bài tự nhiên! Không rút thêm.');
        await sleep(700 * k);
      }

      if (p3) {
        say('Nhà Con rút lá thứ ba.');
        await dealCard(5, p3, 'P3');
        await flipCard(5, 'P3');
        setScores((s) => ({ ...s, P: o.playerScore }));
        say(`Nhà Con ${o.playerScore} điểm.`);
        await sleep(500 * k);
      }
      if (b3) {
        say('Nhà Cái rút lá thứ ba.');
        await dealCard(6, b3, 'B3');
        await flipCard(6, 'B3');
        setScores((s) => ({ ...s, B: o.bankerScore }));
        say(`Nhà Cái ${o.bankerScore} điểm.`);
        await sleep(500 * k);
      }
      setScores({ P: o.playerScore, B: o.bankerScore });

      // Kết quả: dealer chỉ tay về phía bên thắng.
      setWinner(o.result);
      if (o.result === 'PLAYER') {
        lookAt(110);
        await step(() => ({ lean: -14, handL: { x: 120, y: 252 }, handR: REST_R }), 0.4);
        say(`Nhà Con thắng ${o.playerScore} – ${o.bankerScore}!`);
      } else if (o.result === 'BANKER') {
        lookAt(290);
        await step(() => ({ lean: 14, handR: { x: 280, y: 252 }, handL: REST_L }), 0.4);
        say(`Nhà Cái thắng ${o.bankerScore} – ${o.playerScore}!`);
      } else {
        lookAt(200);
        await step(() => ({ lean: 0, handL: { x: 182, y: 248 }, handR: { x: 218, y: 248 } }), 0.4);
        say(`Hòa ${o.playerScore} – ${o.bankerScore}!`);
      }
      return true;
    },
    [dealCard, flipCard, restHands, say, step, k]
  );

  // --- Đặt cược & bắt đầu ván ------------------------------------------------

  const addBet = (side: Side) => {
    if (phase !== 'betting') return;
    setError('');
    const next = bets[side] + chip;
    if (next > table.max) return setError(`Cược tối đa mỗi cửa tại bàn này là $${table.max.toLocaleString()}.`);
    if (totalBet + chip > balance) return setError('Số dư không đủ.');
    setBets((b) => ({ ...b, [side]: next }));
    say(side === 'PLAYER' ? 'Quý khách cược Nhà Con.' : side === 'BANKER' ? 'Quý khách cược Nhà Cái.' : 'Quý khách cược Hòa.');
  };

  const clearBets = () => phase === 'betting' && setBets({ PLAYER: 0, BANKER: 0, TIE: 0 });

  const startRound = async () => {
    if (phase !== 'betting' || totalBet <= 0) return;
    if (totalBet < table.min) return setError(`Tổng cược tối thiểu tại bàn này là $${table.min.toLocaleString()}.`);
    if (token && !isOnline) return setError('Mất kết nối máy chủ, vui lòng thử lại.');
    setError('');
    setPhase('dealing');
    setWinner(null);
    setPayout(null);
    setScores({ P: null, B: null });

    let outcome: RoundOutcome;
    try {
      if (token) {
        setBalanceFromGame((prev) => prev - totalBet);
        const res = await gameApi.baccarat(bets);
        const player = res.playerCards.map(cardFromValue);
        const banker = res.bankerCards.map(cardFromValue);
        outcome = {
          player,
          banker,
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
      // Trả thưởng sau khi dealer công bố kết quả.
      if (token) {
        if (typeof outcome.serverBalance === 'number') setBalanceFromGame(outcome.serverBalance);
        void syncBalance();
      } else if (outcome.winAmount > 0) {
        updateStoreBalance(outcome.winAmount);
      }
      setPayout(outcome.winAmount - totalBet);
      onResult(outcome.result);
      setPhase('result');
      await sleep(2200);
      if (!alive.current) return;
      say('Thu bài, chuẩn bị ván mới.');
      setWinner(null);
      await collectCards();
      setScores({ P: null, B: null });
      setPayout(null);
      setBets({ PLAYER: 0, BANKER: 0, TIE: 0 });
      setPhase('betting');
      say('Mời quý khách đặt cược!');
    } catch {
      // Rời bàn giữa ván: kết quả đã được server ghi nhận, chỉ dừng hoạt cảnh.
      if (alive.current && token) void syncBalance();
    }
  };

  const leave = () => {
    if (phase === 'dealing' && !window.confirm('Ván đang chia. Rời bàn? (kết quả ván vẫn được tính)')) return;
    onLeave();
  };

  return (
    <div className="relative flex min-h-screen w-full flex-col bg-[#05070a] text-slate-100 max-w-md mx-auto font-sans select-none">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 p-3 bg-black/80 border-b border-yellow-500/20">
        <div className="flex items-center gap-2 min-w-0">
          <button onClick={leave} className="flex size-9 shrink-0 items-center justify-center rounded-full bg-black/60 text-yellow-500 border border-yellow-500/30">
            <ArrowLeft size={20} />
          </button>
          <div className="min-w-0">
            <div className="text-yellow-400 font-black text-xs uppercase tracking-wider truncate">{table.name}</div>
            <div className="text-[10px] text-white/50 truncate">
              Dealer {table.dealer} · ${table.min.toLocaleString()}–${table.max.toLocaleString()}
              {!token && ' · Chơi thử'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 bg-black/60 px-3 py-1.5 rounded-full border border-yellow-500/30">
          {token && !isOnline ? <WifiOff size={13} className="text-red-400" /> : <Wallet size={13} className="text-yellow-500" />}
          <span className="text-yellow-400 font-bold text-sm tabular-nums">${balance.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
        </div>
      </div>

      {/* Cảnh bàn chơi + dealer */}
      <div className="relative w-full aspect-[4/3] overflow-hidden">
        <TableScene table={table} scene={scene} gaze={gaze} talking={talking} winner={winner} scores={scores} />

        {/* Lời dealer */}
        <AnimatePresence mode="wait">
          <motion.div
            key={message}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="absolute left-2 top-2 max-w-[46%] rounded-xl rounded-tl-none bg-black/70 border border-yellow-500/30 px-2.5 py-1.5 text-[11px] leading-snug text-white/95 shadow-lg"
          >
            <span className="font-bold text-yellow-400">{table.dealer}: </span>
            {message}
          </motion.div>
        </AnimatePresence>

        <AnimatePresence>
          {payout !== null && (
            <motion.div
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ opacity: 0 }}
              className={`absolute left-1/2 top-[40%] -translate-x-1/2 -translate-y-1/2 rounded-2xl px-5 py-2 font-black text-xl shadow-2xl border ${
                payout > 0 ? 'bg-yellow-500 text-black border-yellow-200' : payout === 0 ? 'bg-slate-700 text-white border-white/30' : 'bg-black/80 text-red-400 border-red-500/40'
              }`}
            >
              {payout > 0 ? `+$${payout.toLocaleString()}` : payout === 0 ? 'Hòa vốn' : `-$${Math.abs(payout).toLocaleString()}`}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Bảng kết quả (bead road) */}
      <div className="px-3 py-2 bg-black/60 border-y border-white/5">
        <div className="grid grid-flow-col grid-rows-3 auto-cols-max gap-1 overflow-x-auto no-scrollbar min-h-[64px] items-center">
          {history.slice(-45).map((r, i) => (
            <ResultDot key={i} r={r} size="md" />
          ))}
          {history.length === 0 && <div className="row-span-3 text-[10px] text-white/40 uppercase tracking-widest">Chưa có kết quả tại bàn này</div>}
        </div>
      </div>

      {/* Cửa cược */}
      <div className="grid grid-cols-[1fr_0.8fr_1fr] gap-2 p-3">
        {(['PLAYER', 'TIE', 'BANKER'] as Side[]).map((side) => {
          const meta =
            side === 'PLAYER'
              ? { label: 'Nhà Con', odds: '1 : 1', cls: 'from-blue-700 to-blue-950 border-blue-400/50' }
              : side === 'BANKER'
                ? { label: 'Nhà Cái', odds: '1 : 0.95', cls: 'from-red-700 to-red-950 border-red-400/50' }
                : { label: 'Hòa', odds: '1 : 8', cls: 'from-green-700 to-green-950 border-green-400/50' };
          const win = winner === side;
          return (
            <button
              key={side}
              onClick={() => addBet(side)}
              disabled={phase !== 'betting'}
              className={`relative rounded-xl border bg-gradient-to-b ${meta.cls} py-3 flex flex-col items-center transition-all ${
                win ? 'ring-4 ring-yellow-400 scale-[1.03]' : ''
              } ${phase !== 'betting' ? 'opacity-90' : 'active:scale-95'}`}
            >
              <span className="text-sm font-black uppercase">{meta.label}</span>
              <span className="text-[10px] text-white/70">{meta.odds}</span>
              <span className={`mt-1 text-xs font-bold tabular-nums ${bets[side] ? 'text-yellow-300' : 'text-white/30'}`}>
                ${bets[side].toLocaleString()}
              </span>
            </button>
          );
        })}
      </div>

      {/* Phỉnh & điều khiển */}
      <div className="flex gap-2 px-3 overflow-x-auto no-scrollbar">
        {CHIPS.map((c) => (
          <button
            key={c}
            onClick={() => setChip(c)}
            className={`shrink-0 size-11 rounded-full border-4 border-dashed text-[11px] font-black transition-transform ${
              chip === c ? 'scale-110 border-yellow-300 bg-yellow-500 text-black shadow-[0_0_12px_rgba(250,204,21,0.6)]' : 'border-white/40 bg-slate-800 text-white'
            }`}
          >
            {c >= 1000 ? `${c / 1000}K` : c}
          </button>
        ))}
      </div>

      {error && <div className="mx-3 mt-2 rounded-lg bg-red-950/70 border border-red-500/40 px-3 py-1.5 text-xs text-red-200">{error}</div>}

      <div className="flex gap-2 p-3 pb-6">
        <button
          onClick={clearBets}
          disabled={phase !== 'betting' || totalBet === 0}
          className="flex items-center justify-center gap-1 rounded-xl border border-white/20 bg-white/5 px-4 py-3 text-sm font-bold disabled:opacity-40"
        >
          <Trash2 size={16} /> Xóa
        </button>
        <button
          onClick={startRound}
          disabled={phase !== 'betting' || totalBet === 0}
          className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-yellow-300 to-yellow-600 text-black py-3 text-sm font-black uppercase tracking-wider disabled:opacity-40"
        >
          <Play size={16} />
          {phase === 'betting' ? `Chia bài · $${totalBet.toLocaleString()}` : phase === 'dealing' ? 'Đang chia bài…' : 'Kết thúc ván'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vẽ cảnh: nỉ bàn, dealer, cánh tay, lá bài
// ---------------------------------------------------------------------------

function TableScene({
  table,
  scene,
  gaze,
  talking,
  winner,
  scores,
}: {
  table: TableConfig;
  scene: Scene;
  gaze: number;
  talking: boolean;
  winner: Side | null;
  scores: { P: number | null; B: number | null };
}) {
  const t = { duration: scene.dur, ease: 'easeInOut' as const };
  const shoulderL = { x: 165 + scene.lean, y: SHOULDER_Y };
  const shoulderR = { x: 235 + scene.lean, y: SHOULDER_Y };
  const armL = armGeometry(shoulderL, scene.handL, 'L');
  const armR = armGeometry(shoulderR, scene.handR, 'R');
  const gid = `felt-${table.id}`;

  return (
    <>
      {/* Lớp nền: phòng, dealer, nỉ bàn, cánh tay */}
      <svg viewBox="0 0 400 300" className="absolute inset-0 h-full w-full">
        <defs>
          <radialGradient id={gid} cx="50%" cy="30%" r="80%">
            <stop offset="0%" stopColor={table.felt} />
            <stop offset="100%" stopColor={table.feltDark} />
          </radialGradient>
          <linearGradient id={`${gid}-wall`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a1208" />
            <stop offset="100%" stopColor="#050505" />
          </linearGradient>
        </defs>
        <rect width="400" height="300" fill={`url(#${gid}-wall)`} />
        {[40, 120, 280, 360].map((x) => (
          <circle key={x} cx={x} cy={14} r={3} fill="#fde68a" opacity={0.55}>
            <animate attributeName="opacity" values="0.3;0.8;0.3" dur={`${2 + (x % 3)}s`} repeatCount="indefinite" />
          </circle>
        ))}

        {/* Thân dealer — nghiêng theo hướng chia bài */}
        <motion.g initial={false} animate={{ x: scene.lean }} transition={t}>
          <DealerBody table={table} />
          <g style={{ transform: `rotate(${gaze * 5}deg)`, transformOrigin: '200px 70px', transformBox: 'view-box', transition: 'transform 0.3s ease-in-out' }}>
            <DealerHead table={table} gaze={gaze} talking={talking} />
          </g>
        </motion.g>

        {/* Nỉ bàn */}
        <path d="M-10 300 L-10 134 Q200 104 410 134 L410 300 Z" fill={`url(#${gid})`} />
        <path d="M-10 134 Q200 104 410 134" fill="none" stroke="#d4af37" strokeWidth={3} />
        <path d="M-10 140 Q200 110 410 140" fill="none" stroke="#000" strokeOpacity={0.25} strokeWidth={4} />

        {/* Vạch in trên nỉ */}
        <path d="M20 262 Q200 232 380 262" fill="none" stroke="#fde68a" strokeOpacity={0.35} strokeWidth={1} />
        <text x={106} y={258} textAnchor="middle" fontSize={11} fontWeight={900} fill={winner === 'PLAYER' ? '#fde047' : '#93c5fd'} opacity={0.9}>
          NHÀ CON{scores.P !== null ? ` · ${scores.P}` : ''}
        </text>
        <text x={294} y={258} textAnchor="middle" fontSize={11} fontWeight={900} fill={winner === 'BANKER' ? '#fde047' : '#fca5a5'} opacity={0.9}>
          NHÀ CÁI{scores.B !== null ? ` · ${scores.B}` : ''}
        </text>
        <text x={200} y={250} textAnchor="middle" fontSize={8} fontWeight={800} fill={winner === 'TIE' ? '#fde047' : '#86efac'} opacity={0.8}>
          HÒA 1:8
        </text>
        <text x={200} y={284} textAnchor="middle" fontSize={7} fill="#fde68a" opacity={0.35} letterSpacing={2}>
          CORONA · BACCARAT
        </text>
        {(Object.keys(SLOTS) as SlotKey[]).map((k) => {
          const s = SLOTS[k];
          return (
            <rect
              key={k}
              x={s.x - 19}
              y={s.y - 27}
              width={38}
              height={54}
              rx={4}
              fill="none"
              stroke="#fde68a"
              strokeOpacity={0.25}
              strokeDasharray="3 3"
              transform={`rotate(${s.rot} ${s.x} ${s.y})`}
            />
          );
        })}

        {/* Khay bài bỏ & hộp shoe */}
        <g transform={`rotate(-8 ${TRAY.x} ${TRAY.y})`}>
          <rect x={TRAY.x - 24} y={TRAY.y - 13} width={48} height={26} rx={4} fill="#1f2937" stroke="#d4af37" strokeWidth={1.2} />
          <rect x={TRAY.x - 19} y={TRAY.y - 9} width={38} height={18} rx={2} fill="#7f1d1d" opacity={0.6} />
        </g>
        <g>
          <path d={`M${SHOE.x - 14} ${SHOE.y - 18} L${SHOE.x + 30} ${SHOE.y - 20} L${SHOE.x + 34} ${SHOE.y + 8} L${SHOE.x - 6} ${SHOE.y + 12} Z`} fill="#111827" stroke="#d4af37" strokeWidth={1.4} />
          <path d={`M${SHOE.x - 12} ${SHOE.y - 4} L${SHOE.x + 4} ${SHOE.y - 6} L${SHOE.x + 6} ${SHOE.y + 8} L${SHOE.x - 8} ${SHOE.y + 10} Z`} fill="#991b1b" />
          <text x={SHOE.x + 14} y={SHOE.y - 2} textAnchor="middle" fontSize={6} fill="#d4af37" fontWeight={800}>
            SHOE
          </text>
        </g>

        {/* Cánh tay (dưới lá bài, bàn tay vẽ ở lớp trên) */}
        {[armL, armR].map((a, i) => (
          <g key={i}>
            <motion.path initial={false} animate={{ d: a.arm }} transition={t} fill="none" stroke={table.uniform} strokeWidth={13} strokeLinecap="round" strokeLinejoin="round" />
            <motion.path initial={false} animate={{ d: a.arm }} transition={t} fill="none" stroke="#000" strokeOpacity={0.18} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
            <motion.path initial={false} animate={{ d: a.cuff }} transition={t} fill="none" stroke="#f8fafc" strokeWidth={13} strokeLinecap="butt" />
          </g>
        ))}
      </svg>

      {/* Lá bài */}
      <div className="absolute inset-0 pointer-events-none">
        {scene.cards.map((c) => (
          <SceneCard key={c.id} c={c} scene={scene} />
        ))}
      </div>

      {/* Lớp trên: bàn tay */}
      <svg viewBox="0 0 400 300" className="absolute inset-0 h-full w-full pointer-events-none">
        <Hand p={scene.handL} side="L" skin={table.skin} t={t} />
        <Hand p={scene.handR} side="R" skin={table.skin} t={t} />
      </svg>
    </>
  );
}

function Hand({ p, side, skin, t }: { p: Pt; side: 'L' | 'R'; skin: string; t: { duration: number; ease: 'easeInOut' } }) {
  const dir = side === 'L' ? 1 : -1;
  return (
    <motion.g initial={false} animate={{ x: p.x, y: p.y }} transition={t}>
      <ellipse cx={0} cy={0} rx={8} ry={6.5} fill={skin} stroke="#00000033" strokeWidth={0.6} />
      {[-4, -1.3, 1.4, 4].map((fx, i) => (
        <ellipse key={i} cx={fx} cy={5.5} rx={1.6} ry={3} fill={skin} stroke="#00000022" strokeWidth={0.4} />
      ))}
      <ellipse cx={7 * dir} cy={1} rx={3} ry={1.8} fill={skin} transform={`rotate(${30 * dir} ${7 * dir} 1)`} />
    </motion.g>
  );
}

const CARD_W = 36;
const CARD_H = 52;

function SceneCard({ c, scene }: { c: TableCard; scene: Scene; key?: React.Key }) {
  let pos: Pt;
  let rot = 0;
  if (c.holder === 'L' || c.holder === 'R') {
    const h = c.holder === 'L' ? scene.handL : scene.handR;
    pos = { x: h.x + c.stack * 2, y: h.y + 6 - c.stack * 1.5 };
    rot = c.holder === 'L' ? -6 : 6;
  } else if (c.holder === 'slot') {
    pos = SLOTS[c.slot];
    rot = SLOTS[c.slot].rot;
  } else if (c.holder === 'tray') {
    pos = TRAY;
    rot = -8;
  } else {
    pos = SHOE;
  }
  const red = c.card.suit === '♥' || c.card.suit === '♦';
  return (
    <motion.div
      initial={{ left: pctX(pos.x), top: pctY(pos.y), rotate: rot, opacity: 0, scale: 0.9 }}
      animate={{ left: pctX(pos.x), top: pctY(pos.y), rotate: rot, opacity: c.gone ? 0 : 1, scale: c.holder === 'tray' ? 0.8 : 1 }}
      transition={{ duration: scene.dur, ease: 'easeInOut' }}
      className="absolute"
      style={{ width: pctX(CARD_W), height: pctY(CARD_H), x: '-50%', y: '-50%', perspective: 600 }}
    >
      <motion.div
        initial={false}
        animate={{ rotateY: c.faceUp ? 180 : 0 }}
        transition={{ duration: 0.45, ease: 'easeInOut' }}
        className="relative h-full w-full"
        style={{ transformStyle: 'preserve-3d' }}
      >
        {/* Mặt sau */}
        <div
          className="absolute inset-0 rounded-[4px] border-2 border-white bg-gradient-to-br from-red-700 to-red-950 shadow-md"
          style={{
            backfaceVisibility: 'hidden',
            backgroundImage: 'repeating-linear-gradient(45deg, rgba(253,224,71,0.25) 0 2px, transparent 2px 6px), linear-gradient(135deg, #b91c1c, #450a0a)',
          }}
        />
        {/* Mặt trước */}
        <div
          className={`absolute inset-0 rounded-[4px] bg-white border border-slate-300 shadow-md flex flex-col justify-between overflow-hidden p-[6%] ${red ? 'text-red-600' : 'text-slate-900'}`}
          style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}
        >
          <div className="leading-none font-black text-[clamp(8px,3vw,14px)]">
            {c.card.rank}
            <div className="text-[0.85em]">{c.card.suit}</div>
          </div>
          <div className="self-center text-[clamp(12px,5vw,22px)] leading-none">{c.card.suit}</div>
          <div className="self-end rotate-180 leading-none font-black text-[clamp(8px,3vw,14px)]">{c.card.rank}</div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function DealerBody({ table }: { table: TableConfig }) {
  return (
    <g>
      {table.hairStyle === 'long' && <path d="M174 50 Q172 92 166 112 L234 112 Q228 92 226 50 Z" fill={table.hair} />}
      <rect x={192} y={62} width={16} height={20} fill={table.skin} />
      <path d="M146 140 Q148 100 170 90 L230 90 Q252 100 254 140 Z" fill={table.uniform} />
      <path d="M186 90 L200 116 L214 90 Z" fill="#f8fafc" />
      <path d="M170 90 L200 130 M230 90 L200 130" stroke="#d4af37" strokeWidth={1.4} fill="none" />
      <path d="M194 93 L200 97 L206 93 L206 101 L200 97 L194 101 Z" fill="#111" />
      <rect x={218} y={104} width={16} height={6} rx={1.5} fill="#d4af37" />
      <text x={226} y={108.6} textAnchor="middle" fontSize={4} fontWeight={800} fill="#111">
        {table.dealer.toUpperCase()}
      </text>
    </g>
  );
}

function DealerHead({ table, gaze, talking }: { table: TableConfig; gaze: number; talking: boolean }) {
  const px = gaze * 1.6;
  return (
    <g>
      {table.hairStyle === 'bun' && <circle cx={200} cy={24} r={9} fill={table.hair} />}
      <ellipse cx={200} cy={50} rx={18} ry={21} fill={table.skin} />
      <ellipse cx={182} cy={52} rx={3} ry={5} fill={table.skin} />
      <ellipse cx={218} cy={52} rx={3} ry={5} fill={table.skin} />
      {/* Tóc */}
      {table.hairStyle === 'short' ? (
        <path d="M181 46 Q180 26 200 26 Q221 26 219 46 Q216 36 206 35 Q196 38 186 36 Q182 40 181 46 Z" fill={table.hair} />
      ) : (
        <path d="M180 54 Q178 26 200 26 Q222 26 220 54 Q216 36 204 34 Q192 40 184 38 Q181 44 180 54 Z" fill={table.hair} />
      )}
      {/* Lông mày */}
      <path d="M188 41 Q193 39 197 41 M203 41 Q207 39 212 41" stroke={table.hair} strokeWidth={1.4} fill="none" strokeLinecap="round" />
      {/* Mắt (chớp) */}
      <g>
        <ellipse cx={193} cy={47} rx={3} ry={2.2} fill="#fff" />
        <ellipse cx={207} cy={47} rx={3} ry={2.2} fill="#fff" />
        <circle cx={193 + px} cy={47} r={1.5} fill="#1f1308" />
        <circle cx={207 + px} cy={47} r={1.5} fill="#1f1308" />
        <rect x={188} y={43} width={24} height={0} fill={table.skin}>
          <animate attributeName="height" values="0;0;6;0" keyTimes="0;0.92;0.96;1" dur="4s" repeatCount="indefinite" />
        </rect>
      </g>
      <path d="M200 49 L198 56 L201 56" stroke="#00000040" strokeWidth={0.8} fill="none" />
      <ellipse cx={189} cy={56} rx={3} ry={1.6} fill="#f87171" opacity={0.25} />
      <ellipse cx={211} cy={56} rx={3} ry={1.6} fill="#f87171" opacity={0.25} />
      {/* Miệng: mấp máy khi nói */}
      <motion.ellipse
        cx={200}
        cy={61.5}
        rx={4}
        fill="#9f1239"
        initial={false}
        animate={talking ? { ry: [0.8, 2.4, 1, 2.2, 0.8] } : { ry: 0.8 }}
        transition={talking ? { duration: 1.1, ease: 'easeInOut' } : { duration: 0.2 }}
      />
    </g>
  );
}
