import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Activity, Play, Square, Pause, RotateCcw, AlertTriangle, StepForward,
  Cpu, Database, ShieldCheck, ShieldAlert, Layers, Terminal, Code2,
  TrendingUp, TrendingDown, Copy, Check, Zap, Radio, Clock, Sliders,
  BarChart3, ArrowUpRight, ArrowDownRight, RefreshCw, X, ChevronRight,
  Lock, Unlock, Filter, Download, Eye, Power
} from 'lucide-react';

// ============================================================================
// 1. STRICT TYPESCRIPT DOMAIN MODELS (NautilusTrader Parity)
// ============================================================================

type KernelState =
  | 'PRE_INITIALIZED'
  | 'READY'
  | 'STARTING'
  | 'RUNNING'
  | 'STOPPING'
  | 'STOPPED'
  | 'DEGRADED'
  | 'FAULTED'
  | 'RESETTING'
  | 'DISPOSED';

type EngineMode = 'BACKTEST' | 'LIVE';
type OrderSide = 'BUY' | 'SELL';
type OrderType = 'MARKET' | 'LIMIT' | 'STOP_MARKET' | 'STOP_LIMIT' | 'ICEBERG';
type TimeInForce = 'GTC' | 'IOC' | 'FOK' | 'DAY' | 'GTD';
type OrderStatus = 'INITIALIZED' | 'SUBMITTED' | 'ACCEPTED' | 'REJECTED' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED';

interface Instrument {
  id: string;
  symbol: string;
  venue: string;
  assetClass: 'CRYPTO_PERP' | 'EQUITY' | 'FX';
  currency: string;
  tickSize: number;
  lotSize: number;
  decimals: number;
  basePrice: number;
  volatility: number;
  leverage: number;
  lotMultiplier: number;
}

interface BookLevel {
  price: number;
  size: number;
  cumulative: number;
}

interface QuoteTick {
  instrumentId: string;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  last: number;
  tsEvent: string; // Nanosecond string (BigInt safe)
  tsInit: string;
  seq: number;
  bids: BookLevel[];
  asks: BookLevel[];
}

interface BusEvent {
  seq: number;
  tsNs: string;
  topic: string;
  type: 'DATA' | 'COMMAND' | 'EVENT' | 'RISK' | 'SYSTEM';
  severity: 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR';
  summary: string;
  payload: Record<string, any>;
}

interface Order {
  clientOrderId: string;
  instrumentId: string;
  side: OrderSide;
  type: OrderType;
  qty: number;
  filledQty: number;
  price: number;
  stopPrice?: number;
  tif: TimeInForce;
  postOnly: boolean;
  reduceOnly: boolean;
  contingency: 'NONE' | 'OCO' | 'OTO';
  status: OrderStatus;
  tsInit: string;
  reason?: string;
  avgPx?: number;
}

interface Fill {
  tradeId: string;
  clientOrderId: string;
  instrumentId: string;
  side: OrderSide;
  qty: number;
  price: number;
  fee: number;
  tsEvent: string;
}

interface Position {
  instrumentId: string;
  side: 'LONG' | 'SHORT' | 'FLAT';
  qty: number;
  entryPrice: number;
  markPrice: number;
  realizedPnL: number;
  unrealizedPnL: number;
  leverage: number;
}

interface RiskAuditLog {
  id: string;
  tsNs: string;
  clientOrderId: string;
  instrumentId: string;
  passed: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
}

interface EquityPoint {
  seq: number;
  equity: number;
  drawdown: number;
  tsNs: string;
}

// ============================================================================
// 2. PRE-CONFIGURED MULTI-ASSET / MULTI-VENUE INSTRUMENTS
// ============================================================================

const INSTRUMENTS: Instrument[] = [
  {
    id: 'BTCUSDT-PERP.BINANCE',
    symbol: 'BTCUSDT-PERP',
    venue: 'BINANCE',
    assetClass: 'CRYPTO_PERP',
    currency: 'USDT',
    tickSize: 0.5,
    lotSize: 0.01,
    decimals: 2,
    basePrice: 94250.0,
    volatility: 0.0007,
    leverage: 20,
    lotMultiplier: 1,
  },
  {
    id: 'ETHUSDT-PERP.OKX',
    symbol: 'ETHUSDT-PERP',
    venue: 'OKX',
    assetClass: 'CRYPTO_PERP',
    currency: 'USDT',
    tickSize: 0.1,
    lotSize: 0.1,
    decimals: 2,
    basePrice: 3420.5,
    volatility: 0.0009,
    leverage: 20,
    lotMultiplier: 1,
  },
  {
    id: 'NVDA.NASDAQ',
    symbol: 'NVDA',
    venue: 'NASDAQ',
    assetClass: 'EQUITY',
    currency: 'USD',
    tickSize: 0.01,
    lotSize: 1,
    decimals: 2,
    basePrice: 138.42,
    volatility: 0.0006,
    leverage: 4,
    lotMultiplier: 1,
  },
  {
    id: 'RELIANCE.NSE',
    symbol: 'RELIANCE',
    venue: 'NSE',
    assetClass: 'EQUITY',
    currency: 'INR',
    tickSize: 0.05,
    lotSize: 1,
    decimals: 2,
    basePrice: 1284.6,
    volatility: 0.0005,
    leverage: 5,
    lotMultiplier: 1,
  },
  {
    id: 'EUR/USD.FXCM',
    symbol: 'EUR/USD',
    venue: 'FXCM',
    assetClass: 'FX',
    currency: 'USD',
    tickSize: 0.00005,
    lotSize: 1000,
    decimals: 5,
    basePrice: 1.04825,
    volatility: 0.00025,
    leverage: 50,
    lotMultiplier: 1,
  },
];

// Deterministic PRNG (Mulberry32) so BACKTEST mode is 100% reproducible
function createSeededRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_EPOCH_NS = BigInt('1766647020000000000'); // Deterministic base timestamp (ns)

function formatNs(nsStr: string): string {
  try {
    const ns = BigInt(nsStr);
    const ms = Number(ns / BigInt(1000000));
    const remNs = (ns % BigInt(1000000)).toString().padStart(6, '0');
    const d = new Date(ms);
    const hh = d.getUTCHours().toString().padStart(2, '0');
    const mm = d.getUTCMinutes().toString().padStart(2, '0');
    const ss = d.getUTCSeconds().toString().padStart(2, '0');
    const mmm = d.getUTCMilliseconds().toString().padStart(3, '0');
    return `${hh}:${mm}:${ss}.${mmm}${remNs.slice(0, 3)}`;
  } catch {
    return '00:00:00.000000';
  }
}

function generateBook(mid: number, inst: Instrument, rng: () => number): { bids: BookLevel[]; asks: BookLevel[]; bid: number; ask: number; bidSize: number; askSize: number } {
  const spreadTicks = 1 + Math.floor(rng() * 2);
  const halfSpread = (inst.tickSize * spreadTicks) / 2;
  const bid = Number((Math.round((mid - halfSpread) / inst.tickSize) * inst.tickSize).toFixed(inst.decimals));
  const ask = Number((Math.round((mid + halfSpread) / inst.tickSize) * inst.tickSize).toFixed(inst.decimals));

  const bids: BookLevel[] = [];
  const asks: BookLevel[] = [];
  let cumBid = 0;
  let cumAsk = 0;

  for (let i = 0; i < 8; i++) {
    const bPrice = Number((bid - i * inst.tickSize).toFixed(inst.decimals));
    const bSize = Number(((0.5 + rng() * 4.5) * inst.lotSize * (inst.assetClass === 'FX' ? 1 : 5)).toFixed(inst.assetClass === 'CRYPTO_PERP' ? 2 : 0));
    cumBid = Number((cumBid + bSize).toFixed(2));
    bids.push({ price: bPrice, size: bSize, cumulative: cumBid });

    const aPrice = Number((ask + i * inst.tickSize).toFixed(inst.decimals));
    const aSize = Number(((0.5 + rng() * 4.5) * inst.lotSize * (inst.assetClass === 'FX' ? 1 : 5)).toFixed(inst.assetClass === 'CRYPTO_PERP' ? 2 : 0));
    cumAsk = Number((cumAsk + aSize).toFixed(2));
    asks.push({ price: aPrice, size: aSize, cumulative: cumAsk });
  }

  return { bids, asks, bid, ask, bidSize: bids[0].size, askSize: asks[0].size };
}

// TypeScript Strategy Source Code Templates for Strategy Inspector
const STRATEGY_CODE = {
  EMA_CROSS: `import { Strategy, QuoteTick, OrderFilled, Side, TimeInForce } from '@nautilus/ts-engine';

/**
 * Deterministic EMA Cross Strategy (Fast 9 / Slow 21)
 * Zero-allocation hot path — runs identically in BACKTEST and LIVE modes.
 */
export class EmaCrossStrategy extends Strategy {
  private readonly fastPeriod = 9;
  private readonly slowPeriod = 21;
  private fastEma = 0;
  private slowEma = 0;
  private initialized = false;

  public onStart(): void {
    this.log.info(\`Subscribing to quotes for \${this.instrument.id}\`);
    this.subscribeQuoteTicks(this.instrument.id);
  }

  public onQuoteTick(tick: QuoteTick): void {
    const mid = (tick.bid + tick.ask) * 0.5;
    if (!this.initialized) {
      this.fastEma = mid;
      this.slowEma = mid;
      this.initialized = true;
      return;
    }

    const prevDiff = this.fastEma - this.slowEma;
    this.fastEma += (2 / (this.fastPeriod + 1)) * (mid - this.fastEma);
    this.slowEma += (2 / (this.slowPeriod + 1)) * (mid - this.slowEma);
    const currDiff = this.fastEma - this.slowEma;

    if (prevDiff <= 0 && currDiff > 0) {
      this.submitOrder(this.orderFactory.market({
        instrumentId: this.instrument.id,
        side: Side.BUY,
        qty: this.config.tradeSize,
        tif: TimeInForce.IOC,
      }));
    } else if (prevDiff >= 0 && currDiff < 0) {
      this.submitOrder(this.orderFactory.market({
        instrumentId: this.instrument.id,
        side: Side.SELL,
        qty: this.config.tradeSize,
        tif: TimeInForce.IOC,
      }));
    }
  }

  public onOrderFilled(event: OrderFilled): void {
    this.log.info(\`FILLED \${event.side} \${event.lastQty} @ \${event.lastPx}\`);
  }
}`,
  MARKET_MAKER: `import { Strategy, QuoteTick, OrderFilled, Side, TimeInForce } from '@nautilus/ts-engine';

/**
 * Avellaneda-Stoikov Inspired Market Maker
 * Quotes symmetric/skewed post-only liquidity around reservation price.
 */
export class AvellanedaMarketMaker extends Strategy {
  private readonly gamma = 0.08;   // Inventory risk aversion
  private readonly baseSpreadBps = 6;

  public onStart(): void {
    this.subscribeQuoteTicks(this.instrument.id);
  }

  public onQuoteTick(tick: QuoteTick): void {
    const mid = (tick.bid + tick.ask) * 0.5;
    const inv = this.cache.position(this.instrument.id)?.netQty ?? 0;

    // Skew reservation price against current inventory
    const reservationPx = mid - inv * this.gamma * this.instrument.tickSize;
    const halfSpread = mid * (this.baseSpreadBps / 10000) * 0.5;

    const bidPx = this.roundToTick(reservationPx - halfSpread);
    const askPx = this.roundToTick(reservationPx + halfSpread);

    this.cancelAllOrders(this.instrument.id);
    this.submitOrder(this.orderFactory.limit({
      instrumentId: this.instrument.id,
      side: Side.BUY,
      price: bidPx,
      qty: this.config.quoteSize,
      postOnly: true,
      tif: TimeInForce.GTC,
    }));
    this.submitOrder(this.orderFactory.limit({
      instrumentId: this.instrument.id,
      side: Side.SELL,
      price: askPx,
      qty: this.config.quoteSize,
      postOnly: true,
      tif: TimeInForce.GTC,
    }));
  }

  public onOrderFilled(event: OrderFilled): void {
    this.log.info(\`MAKER FILL: \${event.side} \${event.lastQty} @ \${event.lastPx}\`);
  }
}`,
  SPREAD_ARB: `import { Strategy, QuoteTick, OrderFilled, Side, TimeInForce } from '@nautilus/ts-engine';

/**
 * Cross-Venue Statistical Pairs / Spread Arbitrage
 * Monitors synthetic basis deviation and captures mean reversion.
 */
export class CrossVenueSpreadArb extends Strategy {
  private readonly zThreshold = 1.65;
  private rollingMean = 0;

  public onStart(): void {
    this.subscribeQuoteTicks('BTCUSDT-PERP.BINANCE');
    this.subscribeQuoteTicks('ETHUSDT-PERP.OKX');
  }

  public onQuoteTick(tick: QuoteTick): void {
    const btc = this.cache.quoteTick('BTCUSDT-PERP.BINANCE');
    const eth = this.cache.quoteTick('ETHUSDT-PERP.OKX');
    if (!btc || !eth) return;

    const ratio = btc.last / eth.last;
    this.rollingMean = this.rollingMean === 0
      ? ratio
      : this.rollingMean * 0.96 + ratio * 0.04;

    const zScore = (ratio - this.rollingMean) / (this.rollingMean * 0.0012);
    if (Math.abs(zScore) > this.zThreshold) {
      const side = zScore > 0 ? Side.SELL : Side.BUY;
      this.submitOrder(this.orderFactory.market({
        instrumentId: this.instrument.id,
        side,
        qty: this.config.tradeSize,
        tif: TimeInForce.FOK,
      }));
    }
  }

  public onOrderFilled(event: OrderFilled): void {
    this.log.info(\`ARB LEG FILLED: \${event.instrumentId} \${event.side} @ \${event.lastPx}\`);
  }
}`,
};

// ============================================================================
// 3. MAIN APPLICATION COMPONENT
// ============================================================================

export default function App() {
  // Kernel & Lifecycle State
  const [kernelState, setKernelState] = useState<KernelState>('PRE_INITIALIZED');
  const [mode, setMode] = useState<EngineMode>('BACKTEST');
  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'ORDERBOOK' | 'STRATEGY' | 'MESSAGEBUS' | 'RISK_CACHE'>('OVERVIEW');
  const [activeInstrumentId, setActiveInstrumentId] = useState<string>(INSTRUMENTS[0].id);

  // Clock & Event Sourcing
  const seqRef = useRef<number>(0);
  const tsNsRef = useRef<bigint>(BASE_EPOCH_NS);
  const rngRef = useRef<() => number>(createSeededRng(42069));
  const emaStateRef = useRef<Record<string, { fast: number; slow: number; init: boolean }>>({});
  const eventLogRef = useRef<BusEvent[]>([]);

  const [clockDisplay, setClockDisplay] = useState<{ seq: number; ns: string }>({
    seq: 0,
    ns: BASE_EPOCH_NS.toString(),
  });

  // Domain State / Cache
  const [quotes, setQuotes] = useState<Record<string, QuoteTick>>(() => {
    const initRng = createSeededRng(1337);
    const map: Record<string, QuoteTick> = {};
    INSTRUMENTS.forEach((inst) => {
      const book = generateBook(inst.basePrice, inst, initRng);
      map[inst.id] = {
        instrumentId: inst.id,
        ...book,
        last: inst.basePrice,
        tsEvent: BASE_EPOCH_NS.toString(),
        tsInit: BASE_EPOCH_NS.toString(),
        seq: 0,
      };
    });
    return map;
  });

  const [events, setEvents] = useState<BusEvent[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [fills, setFills] = useState<Fill[]>([]);
  const [positions, setPositions] = useState<Record<string, Position>>({});
  const [riskLogs, setRiskLogs] = useState<RiskAuditLog[]>([]);
  const [equityCurve, setEquityCurve] = useState<EquityPoint[]>([
    { seq: 0, equity: 100000, drawdown: 0, tsNs: BASE_EPOCH_NS.toString() },
  ]);
  const [peakEquity, setPeakEquity] = useState<number>(100000);
  const [startingCash] = useState<number>(100000);

  // Filters & UI Helpers
  const [busFilter, setBusFilter] = useState<'ALL' | 'DATA' | 'COMMAND' | 'EVENT' | 'RISK' | 'SYSTEM'>('ALL');
  const [isReplaying, setIsReplaying] = useState<boolean>(false);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);

  // Order Entry State
  const [orderSide, setOrderSide] = useState<OrderSide>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('LIMIT');
  const [orderQty, setOrderQty] = useState<string>('0.25');
  const [orderPrice, setOrderPrice] = useState<string>(INSTRUMENTS[0].basePrice.toFixed(2));
  const [stopPrice, setStopPrice] = useState<string>('');
  const [tif, setTif] = useState<TimeInForce>('GTC');
  const [postOnly, setPostOnly] = useState<boolean>(false);
  const [reduceOnly, setReduceOnly] = useState<boolean>(false);
  const [contingency, setContingency] = useState<'NONE' | 'OCO' | 'OTO'>('NONE');

  // Risk Limits Config
  const [riskConfig, setRiskConfig] = useState({
    maxNotional: 150000,
    maxPositionQty: 50,
    maxMarginUtilPct: 80,
    fatFingerPct: 5,
  });

  // Strategies State
  const [activeStrategies, setActiveStrategies] = useState({
    EMA_CROSS: true,
    MARKET_MAKER: false,
    SPREAD_ARB: false,
  });
  const [selectedStrategyDoc, setSelectedStrategyDoc] = useState<'EMA_CROSS' | 'MARKET_MAKER' | 'SPREAD_ARB'>('EMA_CROSS');

  const activeInstrument = useMemo(
    () => INSTRUMENTS.find((i) => i.id === activeInstrumentId) || INSTRUMENTS[0],
    [activeInstrumentId]
  );
  const activeQuote = quotes[activeInstrument.id];

  // Update default limit price when switching instruments
  useEffect(() => {
    const q = quotes[activeInstrumentId];
    if (q) setOrderPrice(q.last.toFixed(activeInstrument.decimals));
  }, [activeInstrumentId]);

  // ------------------------------------------------------------------------
  // Event Bus Publisher (Deterministic Monotonic Sequence)
  // ------------------------------------------------------------------------
  const publishEvent = useCallback(
    (topic: string, type: BusEvent['type'], severity: BusEvent['severity'], summary: string, payload: Record<string, any> = {}) => {
      seqRef.current += 1;
      const stepNs = mode === 'BACKTEST' ? BigInt(250_000_000) : BigInt(15_000_000 + Math.floor(Math.random() * 50_000_000));
      tsNsRef.current += stepNs;
      const ev: BusEvent = {
        seq: seqRef.current,
        tsNs: tsNsRef.current.toString(),
        topic,
        type,
        severity,
        summary,
        payload,
      };
      eventLogRef.current.push(ev);
      setClockDisplay({ seq: ev.seq, ns: ev.tsNs });
      setEvents((prev) => [ev, ...prev.slice(0, 149)]);
      return ev;
    },
    [mode]
  );

  // ------------------------------------------------------------------------
  // Matching Engine & Position Accounting
  // ------------------------------------------------------------------------
  const executeFill = useCallback(
    (order: Order, fillPrice: number) => {
      const inst = INSTRUMENTS.find((i) => i.id === order.instrumentId) || INSTRUMENTS[0];
      const feeRate = order.postOnly ? -0.0001 : 0.0004;
      const fee = Number((order.qty * fillPrice * feeRate).toFixed(4));
      const tradeId = `TRD-${seqRef.current}-${Math.floor(rngRef.current() * 9999)}`;
      const fill: Fill = {
        tradeId,
        clientOrderId: order.clientOrderId,
        instrumentId: order.instrumentId,
        side: order.side,
        qty: order.qty,
        price: fillPrice,
        fee,
        tsEvent: tsNsRef.current.toString(),
      };

      setFills((prev) => [fill, ...prev.slice(0, 99)]);
      setOrders((prev) =>
        prev.map((o) =>
          o.clientOrderId === order.clientOrderId
            ? { ...o, status: 'FILLED', filledQty: order.qty, avgPx: fillPrice }
            : o
        )
      );

      setPositions((prev) => {
        const cur = prev[order.instrumentId] || {
          instrumentId: order.instrumentId,
          side: 'FLAT' as const,
          qty: 0,
          entryPrice: 0,
          markPrice: fillPrice,
          realizedPnL: 0,
          unrealizedPnL: 0,
          leverage: inst.leverage,
        };
        const signedCur = cur.side === 'LONG' ? cur.qty : cur.side === 'SHORT' ? -cur.qty : 0;
        const signedDelta = order.side === 'BUY' ? order.qty : -order.qty;
        const nextSigned = Number((signedCur + signedDelta).toFixed(4));

        let nextEntry = cur.entryPrice;
        let realized = cur.realizedPnL - fee;

        if (signedCur === 0 || Math.sign(signedCur) === Math.sign(signedDelta)) {
          const totalCost = Math.abs(signedCur) * cur.entryPrice + order.qty * fillPrice;
          nextEntry = Math.abs(nextSigned) > 0 ? totalCost / Math.abs(nextSigned) : 0;
        } else {
          const closedQty = Math.min(Math.abs(signedCur), order.qty);
          const dir = Math.sign(signedCur);
          realized += closedQty * (fillPrice - cur.entryPrice) * dir;
          if (Math.abs(nextSigned) > 0 && Math.sign(nextSigned) !== dir) {
            nextEntry = fillPrice;
          }
        }

        const nextSide = nextSigned > 0 ? 'LONG' : nextSigned < 0 ? 'SHORT' : 'FLAT';
        const nextQty = Math.abs(nextSigned);
        const unrealized = nextQty > 0 ? (fillPrice - nextEntry) * nextSigned : 0;

        return {
          ...prev,
          [order.instrumentId]: {
            instrumentId: order.instrumentId,
            side: nextSide,
            qty: nextQty,
            entryPrice: Number(nextEntry.toFixed(inst.decimals)),
            markPrice: fillPrice,
            realizedPnL: Number(realized.toFixed(2)),
            unrealizedPnL: Number(unrealized.toFixed(2)),
            leverage: inst.leverage,
          },
        };
      });

      publishEvent(
        `events.order.filled.${inst.venue}.${inst.symbol}`,
        'EVENT',
        'SUCCESS',
        `FILLED ${order.side} ${order.qty} ${inst.symbol} @ ${fillPrice.toFixed(inst.decimals)}`,
        { tradeId, clientOrderId: order.clientOrderId, price: fillPrice, qty: order.qty, fee }
      );
    },
    [publishEvent]
  );

  // ------------------------------------------------------------------------
  // Pre-Trade RiskEngine Validation Pipeline
  // ------------------------------------------------------------------------
  const submitOrder = useCallback(
    (params: {
      instrumentId: string;
      side: OrderSide;
      type: OrderType;
      qty: number;
      price: number;
      stopPrice?: number;
      tif: TimeInForce;
      postOnly?: boolean;
      reduceOnly?: boolean;
      contingency?: 'NONE' | 'OCO' | 'OTO';
      source?: string;
    }) => {
      if (kernelState !== 'RUNNING' && kernelState !== 'READY' && kernelState !== 'STOPPED') {
        publishEvent('system.risk.warn', 'SYSTEM', 'WARN', `Cannot submit order while kernel is ${kernelState}`, {});
        return;
      }

      const inst = INSTRUMENTS.find((i) => i.id === params.instrumentId) || INSTRUMENTS[0];
      const q = quotes[inst.id];
      const mark = q ? q.last : inst.basePrice;
      const execPx = params.type === 'MARKET' ? (params.side === 'BUY' ? q.ask : q.bid) : params.price;
      const notional = params.qty * execPx;
      const curPos = positions[inst.id];
      const projQty = Math.abs((curPos ? (curPos.side === 'LONG' ? curPos.qty : -curPos.qty) : 0) + (params.side === 'BUY' ? params.qty : -params.qty));
      const marginUtil = (notional / inst.leverage / startingCash) * 100;
      const priceDevPct = Math.abs((execPx - mark) / mark) * 100;

      const checks = [
        {
          name: 'MAX_NOTIONAL',
          ok: notional <= riskConfig.maxNotional,
          detail: `$${notional.toFixed(0)} / $${riskConfig.maxNotional}`,
        },
        {
          name: 'MAX_POSITION_SIZE',
          ok: projQty <= riskConfig.maxPositionQty,
          detail: `${projQty.toFixed(2)} / ${riskConfig.maxPositionQty}`,
        },
        {
          name: 'MARGIN_UTILIZATION',
          ok: marginUtil <= riskConfig.maxMarginUtilPct,
          detail: `${marginUtil.toFixed(1)}% / ${riskConfig.maxMarginUtilPct}%`,
        },
        {
          name: 'FAT_FINGER_COLLAR',
          ok: params.type === 'MARKET' || priceDevPct <= riskConfig.fatFingerPct,
          detail: `${priceDevPct.toFixed(2)}% / ${riskConfig.fatFingerPct}%`,
        },
      ];

      const passed = checks.every((c) => c.ok);
      const clientOrderId = `O-${seqRef.current + 1}-${Math.floor(rngRef.current() * 999)}`;

      publishEvent(
        `commands.order.submit.${inst.venue}.${inst.symbol}`,
        'COMMAND',
        'INFO',
        `${params.source || 'USER'} SUBMIT ${params.side} ${params.qty} ${inst.symbol} (${params.type}${params.contingency && params.contingency !== 'NONE' ? `·${params.contingency}` : ''})`,
        { clientOrderId, qty: params.qty, price: execPx, tif: params.tif }
      );

      setRiskLogs((prev) => [
        {
          id: `RSK-${seqRef.current}`,
          tsNs: tsNsRef.current.toString(),
          clientOrderId,
          instrumentId: inst.id,
          passed,
          checks,
        },
        ...prev.slice(0, 49),
      ]);

      if (!passed) {
        const failedNames = checks.filter((c) => !c.ok).map((c) => c.name).join(', ');
        const rejected: Order = {
          clientOrderId,
          instrumentId: inst.id,
          side: params.side,
          type: params.type,
          qty: params.qty,
          filledQty: 0,
          price: execPx,
          stopPrice: params.stopPrice,
          tif: params.tif,
          postOnly: !!params.postOnly,
          reduceOnly: !!params.reduceOnly,
          contingency: params.contingency || 'NONE',
          status: 'REJECTED',
          tsInit: tsNsRef.current.toString(),
          reason: `RiskEngine rejected: ${failedNames}`,
        };
        setOrders((prev) => [rejected, ...prev]);
        publishEvent(`events.risk.rejected`, 'RISK', 'ERROR', `REJECTED ${clientOrderId}: ${failedNames}`, { checks });
        return;
      }

      publishEvent(`events.risk.checked`, 'RISK', 'SUCCESS', `PASS ${clientOrderId} — All 4 pre-trade checks OK`, { checks });

      const newOrder: Order = {
        clientOrderId,
        instrumentId: inst.id,
        side: params.side,
        type: params.type,
        qty: params.qty,
        filledQty: 0,
        price: execPx,
        stopPrice: params.stopPrice,
        tif: params.tif,
        postOnly: !!params.postOnly,
        reduceOnly: !!params.reduceOnly,
        contingency: params.contingency || 'NONE',
        status: 'ACCEPTED',
        tsInit: tsNsRef.current.toString(),
      };

      setOrders((prev) => [newOrder, ...prev.slice(0, 99)]);

      // Immediate fill check for MARKET or marketable LIMIT
      const isMarketable =
        params.type === 'MARKET' ||
        (params.type === 'LIMIT' && !params.postOnly && ((params.side === 'BUY' && execPx >= q.ask) || (params.side === 'SELL' && execPx <= q.bid)));

      if (isMarketable) {
        executeFill(newOrder, params.side === 'BUY' ? q.ask : q.bid);
      }
    },
    [kernelState, quotes, positions, riskConfig, startingCash, publishEvent, executeFill]
  );

  // ------------------------------------------------------------------------
  // Deterministic Simulation Tick Step
  // ------------------------------------------------------------------------
  const stepTick = useCallback(() => {
    const rng = mode === 'BACKTEST' ? rngRef.current : Math.random;

    setQuotes((prevQuotes) => {
      const nextQuotes: Record<string, QuoteTick> = { ...prevQuotes };
      const updatedMarks: Record<string, number> = {};

      INSTRUMENTS.forEach((inst) => {
        const cur = prevQuotes[inst.id];
        const drift = (rng() - 0.5) * 2 * inst.volatility;
        const nextMid = Math.max(inst.tickSize * 10, cur.last * (1 + drift));
        const roundedMid = Number((Math.round(nextMid / inst.tickSize) * inst.tickSize).toFixed(inst.decimals));
        const book = generateBook(roundedMid, inst, rng);
        const qt: QuoteTick = {
          instrumentId: inst.id,
          ...book,
          last: roundedMid,
          tsEvent: tsNsRef.current.toString(),
          tsInit: tsNsRef.current.toString(),
          seq: seqRef.current + 1,
        };
        nextQuotes[inst.id] = qt;
        updatedMarks[inst.id] = roundedMid;

        // Publish quote tick for active instrument (keep bus crisp and readable)
        if (inst.id === activeInstrumentId) {
          publishEvent(
            `data.quotes.${inst.venue}.${inst.symbol}`,
            'DATA',
            'INFO',
            `BID ${qt.bid.toFixed(inst.decimals)} (${qt.bidSize}) | ASK ${qt.ask.toFixed(inst.decimals)} (${qt.askSize})`,
            { bid: qt.bid, ask: qt.ask, last: qt.last }
          );
        }

        // Strategy Runner: EMA Cross (9 / 21) on active instrument
        if (inst.id === activeInstrumentId && activeStrategies.EMA_CROSS && kernelState === 'RUNNING') {
          const st = emaStateRef.current[inst.id] || { fast: roundedMid, slow: roundedMid, init: false };
          if (!st.init) {
            emaStateRef.current[inst.id] = { fast: roundedMid, slow: roundedMid, init: true };
          } else {
            const prevDiff = st.fast - st.slow;
            const fast = st.fast + (2 / 10) * (roundedMid - st.fast);
            const slow = st.slow + (2 / 22) * (roundedMid - st.slow);
            const currDiff = fast - slow;
            emaStateRef.current[inst.id] = { fast, slow, init: true };

            if ((prevDiff <= 0 && currDiff > 0) || (prevDiff >= 0 && currDiff < 0)) {
              const side: OrderSide = currDiff > 0 ? 'BUY' : 'SELL';
              const stratQty = inst.assetClass === 'CRYPTO_PERP' ? 0.05 : inst.assetClass === 'FX' ? 1000 : 1;
              submitOrder({
                instrumentId: inst.id,
                side,
                type: 'MARKET',
                qty: stratQty,
                price: roundedMid,
                tif: 'IOC',
                source: 'EMA_CROSS',
              });
            }
          }
        }
      });

      // Match resting limit orders
      setOrders((prevOrders) => {
        prevOrders.forEach((o) => {
          if (o.status === 'ACCEPTED' && o.type === 'LIMIT') {
            const q = nextQuotes[o.instrumentId];
            if (q && ((o.side === 'BUY' && q.ask <= o.price) || (o.side === 'SELL' && q.bid >= o.price))) {
              executeFill(o, o.price);
            }
          }
        });
        return prevOrders;
      });

      // Mark-to-market positions & Equity Curve
      setPositions((prevPos) => {
        let totalRealized = 0;
        let totalUnrealized = 0;
        const nextPos: Record<string, Position> = { ...prevPos };
        Object.keys(nextPos).forEach((id) => {
          const p = nextPos[id];
          const mark = updatedMarks[id] ?? p.markPrice;
          const signed = p.side === 'LONG' ? p.qty : p.side === 'SHORT' ? -p.qty : 0;
          const unreal = signed !== 0 ? (mark - p.entryPrice) * signed : 0;
          nextPos[id] = { ...p, markPrice: mark, unrealizedPnL: Number(unreal.toFixed(2)) };
          totalRealized += p.realizedPnL;
          totalUnrealized += unreal;
        });

        const eq = Number((startingCash + totalRealized + totalUnrealized).toFixed(2));
        setPeakEquity((prevPeak) => {
          const nextPeak = Math.max(prevPeak, eq);
          const dd = nextPeak > 0 ? ((nextPeak - eq) / nextPeak) * 100 : 0;
          setEquityCurve((prevCurve) => [
            ...prevCurve.slice(-79),
            { seq: seqRef.current, equity: eq, drawdown: Number(dd.toFixed(3)), tsNs: tsNsRef.current.toString() },
          ]);
          return nextPeak;
        });

        return nextPos;
      });

      return nextQuotes;
    });
  }, [mode, activeInstrumentId, activeStrategies.EMA_CROSS, kernelState, publishEvent, submitOrder, executeFill, startingCash]);

  // Auto-run timer when kernelState === RUNNING
  useEffect(() => {
    if (kernelState !== 'RUNNING') return;
    const intervalMs = mode === 'LIVE' ? 650 : 950;
    const id = setInterval(() => {
      stepTick();
    }, intervalMs);
    return () => clearInterval(id);
  }, [kernelState, mode, stepTick]);

  // ------------------------------------------------------------------------
  // Kernel Lifecycle Actions
  // ------------------------------------------------------------------------
  const handleInit = () => {
    setKernelState('READY');
    publishEvent('system.kernel.state', 'SYSTEM', 'SUCCESS', 'Kernel initialized -> READY (Cache & MessageBus online)', {});
  };

  const handleStart = () => {
    if (kernelState === 'PRE_INITIALIZED') {
      handleInit();
    }
    setKernelState('STARTING');
    publishEvent('system.kernel.state', 'SYSTEM', 'INFO', `Engine STARTING in ${mode} mode...`, { mode });
    setTimeout(() => {
      setKernelState('RUNNING');
      publishEvent('system.kernel.state', 'SYSTEM', 'SUCCESS', `Engine RUNNING — Deterministic clock active (${mode})`, {});
    }, 220);
  };

  const handleStop = () => {
    setKernelState('STOPPING');
    setTimeout(() => {
      setKernelState('STOPPED');
      publishEvent('system.kernel.state', 'SYSTEM', 'WARN', 'Engine STOPPED cleanly — Resting orders preserved in Cache', {});
    }, 180);
  };

  const handleFault = () => {
    setKernelState('FAULTED');
    publishEvent('system.kernel.fault', 'SYSTEM', 'ERROR', 'CRITICAL: Simulated Venue WebSocket Heartbeat Timeout -> FAULTED', { code: 'ERR_WS_TIMEOUT' });
  };

  const handleReset = () => {
    setKernelState('RESETTING');
    rngRef.current = createSeededRng(42069);
    emaStateRef.current = {};
    seqRef.current = 0;
    tsNsRef.current = BASE_EPOCH_NS;
    eventLogRef.current = [];
    setClockDisplay({ seq: 0, ns: BASE_EPOCH_NS.toString() });
    setEvents([]);
    setOrders([]);
    setFills([]);
    setPositions({});
    setRiskLogs([]);
    setEquityCurve([{ seq: 0, equity: startingCash, drawdown: 0, tsNs: BASE_EPOCH_NS.toString() }]);
    setPeakEquity(startingCash);
    setTimeout(() => {
      setKernelState('READY');
      publishEvent('system.kernel.reset', 'SYSTEM', 'INFO', 'Kernel RESET complete — State cleared, PRNG seed restored (42069)', {});
    }, 250);
  };

  const handleReplay = () => {
    if (isReplaying || events.length === 0) return;
    setIsReplaying(true);
    const snapshot = [...eventLogRef.current].slice(-30);
    setEvents([]);
    let idx = 0;
    const timer = setInterval(() => {
      if (idx >= snapshot.length) {
        clearInterval(timer);
        setIsReplaying(false);
        return;
      }
      const ev = snapshot[idx];
      setEvents((prev) => [ev, ...prev.slice(0, 149)]);
      setClockDisplay({ seq: ev.seq, ns: ev.tsNs });
      idx++;
    }, 60);
  };

  const cancelOrder = (clientOrderId: string) => {
    setOrders((prev) => prev.map((o) => (o.clientOrderId === clientOrderId ? { ...o, status: 'CANCELED' } : o)));
    publishEvent('events.order.canceled', 'EVENT', 'WARN', `CANCELED ${clientOrderId}`, { clientOrderId });
  };

  const handleManualOrderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const qty = parseFloat(orderQty);
    const price = parseFloat(orderPrice);
    if (!qty || qty <= 0) return;
    submitOrder({
      instrumentId: activeInstrument.id,
      side: orderSide,
      type: orderType,
      qty,
      price: isNaN(price) ? activeQuote.last : price,
      stopPrice: stopPrice ? parseFloat(stopPrice) : undefined,
      tif,
      postOnly,
      reduceOnly,
      contingency,
      source: 'MANUAL',
    });
  };

  // Portfolio Summary Metrics
  const portfolioStats = useMemo(() => {
    const posList = Object.values(positions);
    const realized = posList.reduce((acc, p) => acc + p.realizedPnL, 0);
    const unrealized = posList.reduce((acc, p) => acc + p.unrealizedPnL, 0);
    const equity = startingCash + realized + unrealized;
    const latestDd = equityCurve[equityCurve.length - 1]?.drawdown || 0;
    return {
      equity,
      realized,
      unrealized,
      pnlPct: ((equity - startingCash) / startingCash) * 100,
      drawdown: latestDd,
      openPositions: posList.filter((p) => p.side !== 'FLAT').length,
      workingOrders: orders.filter((o) => o.status === 'ACCEPTED').length,
    };
  }, [positions, startingCash, equityCurve, orders]);

  const filteredEvents = useMemo(
    () => (busFilter === 'ALL' ? events : events.filter((e) => e.type === busFilter)),
    [events, busFilter]
  );

  // State Badge Styling
  const stateBadgeColor: Record<KernelState, string> = {
    PRE_INITIALIZED: 'bg-slate-800 text-slate-300 border-slate-700',
    READY: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
    STARTING: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    RUNNING: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    STOPPING: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    STOPPED: 'bg-slate-700/60 text-slate-300 border-slate-600',
    DEGRADED: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
    FAULTED: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
    RESETTING: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
    DISPOSED: 'bg-slate-900 text-slate-500 border-slate-800',
  };

  // Equity SVG Path
  const equityChart = useMemo(() => {
    const w = 680;
    const h = 160;
    if (equityCurve.length < 2) {
      return { line: `0,${h / 2} ${w},${h / 2}`, area: `0,${h} 0,${h / 2} ${w},${h / 2} ${w},${h}`, min: 99900, max: 100100 };
    }
    const vals = equityCurve.map((p) => p.equity);
    const min = Math.min(...vals) - 20;
    const max = Math.max(...vals) + 20;
    const range = max - min || 1;
    const pts = equityCurve.map((p, i) => {
      const x = (i / (equityCurve.length - 1)) * w;
      const y = h - ((p.equity - min) / range) * (h - 16) - 8;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      line: pts.join(' '),
      area: `0,${h} ${pts.join(' ')} ${w},${h}`,
      min,
      max,
    };
  }, [equityCurve]);

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-100 font-sans selection:bg-cyan-500/30 selection:text-cyan-200 flex flex-col">
      {/* ================================================================== */}
      {/* TOP KERNEL COMMAND BAR                                             */}
      {/* ================================================================== */}
      <header className="sticky top-0 z-30 border-b border-[#1E293B] bg-[#07090E]/95 backdrop-blur-md">
        <div className="max-w-[1680px] mx-auto px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          {/* Brand & Kernel State */}
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-500 to-emerald-500 flex items-center justify-center shadow-lg shadow-cyan-500/10">
              <Cpu className="w-4 h-4 text-[#07090E] stroke-[2.5]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-wider text-white font-mono">
                  NAUTILUS <span className="text-cyan-400">// TS-ENGINE</span>
                </span>
                <span className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${stateBadgeColor[kernelState]}`}>
                  {kernelState === 'RUNNING' && <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1.5 animate-pulse" />}
                  {kernelState}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono text-slate-400 mt-0.5 tabular-nums">
                <span className="flex items-center gap-1">
                  <Clock className="w-3 h-3 text-cyan-400" />
                  {formatNs(clockDisplay.ns)} UTC
                </span>
                <span className="text-slate-600">|</span>
                <span>SEQ #{clockDisplay.seq.toLocaleString()}</span>
              </div>
            </div>
          </div>

          {/* Mode Switcher & Lifecycle Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switch */}
            <div className="flex items-center p-0.5 rounded-lg bg-[#0D1117] border border-[#1E293B] text-[11px] font-mono">
              <button
                onClick={() => {
                  setMode('BACKTEST');
                  publishEvent('system.mode', 'SYSTEM', 'WARN', 'Switched to BACKTEST mode (deterministic ns clock)', {});
                }}
                className={`px-2.5 py-1 rounded-md transition ${
                  mode === 'BACKTEST' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                BACKTEST
              </button>
              <button
                onClick={() => {
                  setMode('LIVE');
                  publishEvent('system.mode', 'SYSTEM', 'INFO', 'Switched to LIVE mode (streaming WS simulation)', {});
                }}
                className={`px-2.5 py-1 rounded-md transition ${
                  mode === 'LIVE' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                LIVE
              </button>
            </div>

            {/* Lifecycle Action Buttons */}
            <div className="flex items-center gap-1.5">
              {kernelState === 'PRE_INITIALIZED' && (
                <button
                  onClick={handleInit}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 transition"
                >
                  <Power className="w-3.5 h-3.5" /> Initialize
                </button>
              )}

              {kernelState !== 'RUNNING' ? (
                <button
                  onClick={handleStart}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 transition"
                >
                  <Play className="w-3.5 h-3.5" /> Start
                </button>
              ) : (
                <button
                  onClick={handleStop}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 transition"
                >
                  <Pause className="w-3.5 h-3.5" /> Stop
                </button>
              )}

              <button
                onClick={stepTick}
                title="Step +1 Deterministic Tick"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-[#0D1117] hover:bg-slate-800 text-slate-200 border border-[#1E293B] transition"
              >
                <StepForward className="w-3.5 h-3.5 text-cyan-400" /> +1 Tick
              </button>

              <button
                onClick={handleFault}
                title="Inject Fault"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 transition"
              >
                <AlertTriangle className="w-3.5 h-3.5" /> Fault
              </button>

              <button
                onClick={handleReset}
                title="Reset Kernel & Cache"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium bg-[#0D1117] hover:bg-slate-800 text-slate-300 border border-[#1E293B] transition"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset
              </button>
            </div>
          </div>
        </div>

        {/* Navigation Tabs + Instrument Strip */}
        <div className="border-t border-[#1E293B]/80 bg-[#0A0E14]">
          <div className="max-w-[1680px] mx-auto px-3 sm:px-5 flex flex-wrap items-center justify-between gap-2">
            <nav className="flex items-center gap-1 overflow-x-auto">
              {[
                { id: 'OVERVIEW', label: 'Overview', icon: BarChart3 },
                { id: 'ORDERBOOK', label: 'Order Book & Execution', icon: Layers },
                { id: 'STRATEGY', label: 'Strategy Code (TS)', icon: Code2 },
                { id: 'MESSAGEBUS', label: 'MessageBus & Replay', icon: Radio },
                { id: 'RISK_CACHE', label: 'Risk / Cache Inspector', icon: ShieldCheck },
              ].map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setActiveTab(t.id as any)}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition whitespace-nowrap ${
                      active
                        ? 'border-cyan-400 text-cyan-300 bg-cyan-500/5'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </nav>

            {/* Quick Instrument Selector */}
            <div className="flex items-center gap-1.5 py-1.5 overflow-x-auto">
              {INSTRUMENTS.map((inst) => {
                const q = quotes[inst.id];
                const active = inst.id === activeInstrumentId;
                return (
                  <button
                    key={inst.id}
                    onClick={() => setActiveInstrumentId(inst.id)}
                    className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums border transition whitespace-nowrap ${
                      active
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                        : 'bg-[#0D1117] border-[#1E293B] text-slate-400 hover:border-slate-600'
                    }`}
                  >
                    <span className="font-semibold text-white">{inst.symbol}</span>{' '}
                    <span className="text-slate-400">{q ? q.last.toFixed(inst.decimals) : ''}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      {/* ================================================================== */}
      {/* MAIN TERMINAL WORKSPACE                                            */}
      {/* ================================================================== */}
      <main className="flex-1 max-w-[1680px] w-full mx-auto p-3 sm:p-5 space-y-4">
        {/* Top KPI Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="p-3.5 rounded-xl bg-[#0D1117] border border-[#1E293B]">
            <p className="text-[11px] font-mono text-slate-400 uppercase">Total Equity</p>
            <p className="text-lg font-mono font-bold text-white tabular-nums mt-0.5">
              ${portfolioStats.equity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
            <p className={`text-[11px] font-mono tabular-nums mt-0.5 ${portfolioStats.pnlPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {portfolioStats.pnlPct >= 0 ? '+' : ''}
              {portfolioStats.pnlPct.toFixed(3)}% from $100k
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0D1117] border border-[#1E293B]">
            <p className="text-[11px] font-mono text-slate-400 uppercase">Unrealized PnL</p>
            <p className={`text-lg font-mono font-bold tabular-nums mt-0.5 ${portfolioStats.unrealized >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {portfolioStats.unrealized >= 0 ? '+' : ''}${portfolioStats.unrealized.toFixed(2)}
            </p>
            <p className="text-[11px] font-mono text-slate-500 mt-0.5">Realized: ${portfolioStats.realized.toFixed(2)}</p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0D1117] border border-[#1E293B]">
            <p className="text-[11px] font-mono text-slate-400 uppercase">Max Drawdown</p>
            <p className="text-lg font-mono font-bold text-amber-400 tabular-nums mt-0.5">-{portfolioStats.drawdown.toFixed(3)}%</p>
            <p className="text-[11px] font-mono text-slate-500 mt-0.5">Peak: ${peakEquity.toFixed(2)}</p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0D1117] border border-[#1E293B]">
            <p className="text-[11px] font-mono text-slate-400 uppercase">Positions / Orders</p>
            <p className="text-lg font-mono font-bold text-cyan-300 tabular-nums mt-0.5">
              {portfolioStats.openPositions} <span className="text-slate-600 font-normal">/</span> {portfolioStats.workingOrders}
            </p>
            <p className="text-[11px] font-mono text-slate-500 mt-0.5">Fills recorded: {fills.length}</p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0D1117] border border-[#1E293B] col-span-2 lg:col-span-1">
            <p className="text-[11px] font-mono text-slate-400 uppercase">Active Instrument</p>
            <p className="text-lg font-mono font-bold text-white tabular-nums mt-0.5">
              {activeQuote?.last.toFixed(activeInstrument.decimals)}
            </p>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">
              {activeInstrument.venue}:{activeInstrument.symbol} ({activeInstrument.leverage}x)
            </p>
          </div>
        </div>

        {/* ============================================================== */}
        {/* TAB 1: OVERVIEW                                                */}
        {/* ============================================================== */}
        {activeTab === 'OVERVIEW' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Equity Curve Chart */}
            <div className="xl:col-span-8 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">Equity Curve & Real-Time PnL</h2>
                  <p className="text-[11px] text-slate-500">Synchronized with deterministic nanosecond clock</p>
                </div>
                <span className="text-[11px] font-mono text-cyan-400 tabular-nums">{equityCurve.length} samples</span>
              </div>
              <div className="flex-1 min-h-[180px] flex items-center">
                <svg viewBox="0 0 680 160" className="w-full h-44 overflow-visible">
                  <defs>
                    <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10B981" stopOpacity="0.3" />
                      <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <line x1="0" y1="40" x2="680" y2="40" stroke="#1E293B" strokeDasharray="3 3" />
                  <line x1="0" y1="80" x2="680" y2="80" stroke="#1E293B" strokeDasharray="3 3" />
                  <line x1="0" y1="120" x2="680" y2="120" stroke="#1E293B" strokeDasharray="3 3" />
                  <polygon points={equityChart.area} fill="url(#eqGrad)" />
                  <polyline points={equityChart.line} fill="none" stroke="#10B981" strokeWidth="2" strokeLinejoin="round" />
                </svg>
              </div>
            </div>

            {/* Active Strategies Toggle Panel */}
            <div className="xl:col-span-4 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">Strategy Runner</h2>
                <button
                  onClick={() => setActiveTab('STRATEGY')}
                  className="text-[11px] font-mono text-cyan-400 hover:underline flex items-center gap-0.5"
                >
                  Inspect TS <ChevronRight className="w-3 h-3" />
                </button>
              </div>
              {[
                { key: 'EMA_CROSS', name: 'EMA Cross (9 / 21)', desc: 'Auto-executes on active instrument crossovers' },
                { key: 'MARKET_MAKER', name: 'Avellaneda-Stoikov MM', desc: 'Symmetric post-only liquidity quoting' },
                { key: 'SPREAD_ARB', name: 'Cross-Venue Spread Arb', desc: 'BTC/ETH synthetic z-score mean reversion' },
              ].map((s) => {
                const enabled = activeStrategies[s.key as keyof typeof activeStrategies];
                return (
                  <div key={s.key} className="p-3 rounded-lg bg-[#07090E] border border-[#1E293B] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-mono font-semibold text-white">{s.name}</p>
                      <p className="text-[11px] text-slate-400 truncate">{s.desc}</p>
                    </div>
                    <button
                      onClick={() =>
                        setActiveStrategies((prev) => ({
                          ...prev,
                          [s.key]: !prev[s.key as keyof typeof prev],
                        }))
                      }
                      className={`px-2.5 py-1 rounded text-[10px] font-mono font-bold border transition shrink-0 ${
                        enabled
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      {enabled ? 'ACTIVE' : 'OFF'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Active Positions Table */}
            <div className="xl:col-span-7 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] overflow-x-auto">
              <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold mb-3">Active Positions</h2>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1E293B]">
                  <tr>
                    <th className="pb-2">Symbol</th>
                    <th className="pb-2">Side</th>
                    <th className="pb-2">Qty</th>
                    <th className="pb-2">Entry</th>
                    <th className="pb-2">Mark</th>
                    <th className="pb-2 text-right">Unrealized</th>
                    <th className="pb-2 text-right">Realized</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]/60">
                  {Object.values(positions).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        No open positions yet — Start the engine or submit an order.
                      </td>
                    </tr>
                  ) : (
                    Object.values(positions).map((p) => (
                      <tr key={p.instrumentId} className="hover:bg-slate-800/30">
                        <td className="py-2 font-semibold text-white">{p.instrumentId.split('.')[0]}</td>
                        <td className="py-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              p.side === 'LONG' ? 'bg-emerald-500/15 text-emerald-400' : p.side === 'SHORT' ? 'bg-rose-500/15 text-rose-400' : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {p.side}
                          </span>
                        </td>
                        <td className="py-2">{p.qty}</td>
                        <td className="py-2">{p.entryPrice}</td>
                        <td className="py-2">{p.markPrice}</td>
                        <td className={`py-2 text-right ${p.unrealizedPnL >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {p.unrealizedPnL >= 0 ? '+' : ''}${p.unrealizedPnL.toFixed(2)}
                        </td>
                        <td className={`py-2 text-right ${p.realizedPnL >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {p.realizedPnL >= 0 ? '+' : ''}${p.realizedPnL.toFixed(2)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Live Event Bus Tail */}
            <div className="xl:col-span-5 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B]">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">Live MessageBus Tail</h2>
                <button onClick={() => setActiveTab('MESSAGEBUS')} className="text-[11px] font-mono text-cyan-400 hover:underline">
                  Full Inspector →
                </button>
              </div>
              <div className="space-y-1.5 max-h-[210px] overflow-y-auto font-mono text-[11px]">
                {events.slice(0, 12).map((ev) => (
                  <div key={ev.seq} className="p-1.5 rounded bg-[#07090E] border border-[#1E293B]/80 flex items-start gap-2">
                    <span className="text-slate-600 tabular-nums shrink-0">#{ev.seq}</span>
                    <span
                      className={`text-[9px] px-1 rounded font-bold shrink-0 ${
                        ev.severity === 'SUCCESS'
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : ev.severity === 'ERROR'
                          ? 'bg-rose-500/20 text-rose-400'
                          : ev.severity === 'WARN'
                          ? 'bg-amber-500/20 text-amber-400'
                          : 'bg-cyan-500/15 text-cyan-400'
                      }`}
                    >
                      {ev.type}
                    </span>
                    <span className="text-slate-300 truncate">{ev.summary}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 2: ORDER BOOK & EXECUTION                                  */}
        {/* ============================================================== */}
        {activeTab === 'ORDERBOOK' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* L2 Depth Ladder */}
            <div className="lg:col-span-4 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B]">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">
                  L2 Order Book · {activeInstrument.symbol}
                </h2>
                <span className="text-[11px] font-mono text-slate-400">
                  Spread: {(activeQuote.ask - activeQuote.bid).toFixed(activeInstrument.decimals)}
                </span>
              </div>
              <div className="grid grid-cols-3 text-[10px] font-mono text-slate-500 pb-1.5 border-b border-[#1E293B]">
                <span>Price</span>
                <span className="text-right">Size</span>
                <span className="text-right">Cumul</span>
              </div>
              {/* Asks (Reversed) */}
              <div className="space-y-0.5 py-1.5 font-mono text-[11px] tabular-nums">
                {[...activeQuote.asks].reverse().map((lvl, idx) => (
                  <div key={idx} className="grid grid-cols-3 py-0.5 px-1 rounded relative overflow-hidden">
                    <div
                      className="absolute right-0 top-0 bottom-0 bg-rose-500/10"
                      style={{ width: `${Math.min(100, (lvl.cumulative / (activeQuote.asks[7]?.cumulative || 1)) * 100)}%` }}
                    />
                    <span className="text-rose-400 relative">{lvl.price.toFixed(activeInstrument.decimals)}</span>
                    <span className="text-right text-slate-200 relative">{lvl.size}</span>
                    <span className="text-right text-slate-500 relative">{lvl.cumulative}</span>
                  </div>
                ))}
              </div>
              {/* Spread Mid Banner */}
              <div className="my-1.5 py-1.5 px-2 rounded bg-[#07090E] border border-[#1E293B] flex items-center justify-between font-mono text-xs">
                <span className="text-white font-bold">{activeQuote.last.toFixed(activeInstrument.decimals)}</span>
                <span className="text-[10px] text-cyan-400">MID / MARK</span>
              </div>
              {/* Bids */}
              <div className="space-y-0.5 py-1.5 font-mono text-[11px] tabular-nums">
                {activeQuote.bids.map((lvl, idx) => (
                  <div key={idx} className="grid grid-cols-3 py-0.5 px-1 rounded relative overflow-hidden">
                    <div
                      className="absolute right-0 top-0 bottom-0 bg-emerald-500/10"
                      style={{ width: `${Math.min(100, (lvl.cumulative / (activeQuote.bids[7]?.cumulative || 1)) * 100)}%` }}
                    />
                    <span className="text-emerald-400 relative">{lvl.price.toFixed(activeInstrument.decimals)}</span>
                    <span className="text-right text-slate-200 relative">{lvl.size}</span>
                    <span className="text-right text-slate-500 relative">{lvl.cumulative}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Order Entry Form */}
            <form onSubmit={handleManualOrderSubmit} className="lg:col-span-4 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
              <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">Order Entry · Risk-Gated</h2>

              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#07090E] border border-[#1E293B]">
                <button
                  type="button"
                  onClick={() => setOrderSide('BUY')}
                  className={`py-1.5 rounded text-xs font-mono font-bold transition ${
                    orderSide === 'BUY' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'text-slate-400'
                  }`}
                >
                  BUY / LONG
                </button>
                <button
                  type="button"
                  onClick={() => setOrderSide('SELL')}
                  className={`py-1.5 rounded text-xs font-mono font-bold transition ${
                    orderSide === 'SELL' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'text-slate-400'
                  }`}
                >
                  SELL / SHORT
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 mb-1">Order Type</label>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as OrderType)}
                    className="w-full h-8 px-2 rounded bg-[#07090E] border border-[#1E293B] text-xs font-mono"
                  >
                    {['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT', 'ICEBERG'].map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 mb-1">Time-In-Force</label>
                  <select
                    value={tif}
                    onChange={(e) => setTif(e.target.value as TimeInForce)}
                    className="w-full h-8 px-2 rounded bg-[#07090E] border border-[#1E293B] text-xs font-mono"
                  >
                    {['GTC', 'IOC', 'FOK', 'DAY', 'GTD'].map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 mb-1">Quantity ({activeInstrument.symbol})</label>
                  <input
                    type="number"
                    step="any"
                    value={orderQty}
                    onChange={(e) => setOrderQty(e.target.value)}
                    className="w-full h-8 px-2.5 rounded bg-[#07090E] border border-[#1E293B] text-xs font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 mb-1">Limit Price</label>
                  <input
                    type="number"
                    step="any"
                    disabled={orderType === 'MARKET'}
                    value={orderPrice}
                    onChange={(e) => setOrderPrice(e.target.value)}
                    className="w-full h-8 px-2.5 rounded bg-[#07090E] border border-[#1E293B] text-xs font-mono tabular-nums disabled:opacity-40"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-mono text-slate-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={postOnly} onChange={(e) => setPostOnly(e.target.checked)} className="accent-cyan-500" />
                  Post-Only
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} className="accent-cyan-500" />
                  Reduce-Only
                </label>
                <select
                  value={contingency}
                  onChange={(e) => setContingency(e.target.value as any)}
                  className="px-2 py-0.5 rounded bg-[#07090E] border border-[#1E293B] text-[10px]"
                >
                  <option value="NONE">No Contingency</option>
                  <option value="OCO">OCO</option>
                  <option value="OTO">OTO</option>
                </select>
              </div>

              <button
                type="submit"
                className={`w-full py-2.5 rounded-lg text-xs font-mono font-bold tracking-wider transition ${
                  orderSide === 'BUY'
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-[#07090E]'
                    : 'bg-rose-500 hover:bg-rose-400 text-white'
                }`}
              >
                SUBMIT {orderSide} {orderType}
              </button>
            </form>

            {/* Working Orders & Fills */}
            <div className="lg:col-span-4 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] flex flex-col">
              <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold mb-3">Orders Ledger ({orders.length})</h2>
              <div className="flex-1 space-y-1.5 max-h-[360px] overflow-y-auto font-mono text-[11px]">
                {orders.length === 0 ? (
                  <p className="text-slate-500 text-center py-8">No orders submitted yet.</p>
                ) : (
                  orders.map((o) => (
                    <div key={o.clientOrderId} className="p-2 rounded bg-[#07090E] border border-[#1E293B] flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className={o.side === 'BUY' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>{o.side}</span>
                          <span className="text-white">{o.qty}</span>
                          <span className="text-slate-400">@ {o.price}</span>
                        </div>
                        <p className="text-[10px] text-slate-500 truncate">{o.clientOrderId} · {o.type} · {o.tif}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`text-[9px] px-1.5 py-0.5 rounded font-bold ${
                            o.status === 'FILLED'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : o.status === 'REJECTED'
                              ? 'bg-rose-500/20 text-rose-300'
                              : o.status === 'CANCELED'
                              ? 'bg-slate-700 text-slate-400'
                              : 'bg-cyan-500/20 text-cyan-300'
                          }`}
                        >
                          {o.status}
                        </span>
                        {o.status === 'ACCEPTED' && (
                          <button onClick={() => cancelOrder(o.clientOrderId)} className="text-rose-400 hover:text-rose-300" title="Cancel Order">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 3: STRATEGY CODE (TypeScript Inspector)                    */}
        {/* ============================================================== */}
        {activeTab === 'STRATEGY' && (
          <div className="p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(['EMA_CROSS', 'MARKET_MAKER', 'SPREAD_ARB'] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => setSelectedStrategyDoc(k)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono border transition ${
                      selectedStrategyDoc === k
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                        : 'bg-[#07090E] border-[#1E293B] text-slate-400 hover:text-white'
                    }`}
                  >
                    {k}.ts
                  </button>
                ))}
              </div>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(STRATEGY_CODE[selectedStrategyDoc]);
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 1800);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono bg-[#07090E] border border-[#1E293B] hover:border-cyan-500/40 text-slate-200 transition"
              >
                {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCode ? 'Copied!' : 'Copy TypeScript'}
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-[#07090E] border border-[#1E293B] text-xs font-mono text-cyan-100/90 overflow-x-auto leading-relaxed">
              <code>{STRATEGY_CODE[selectedStrategyDoc]}</code>
            </pre>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 4: MESSAGEBUS & EVENT-SOURCED REPLAY                       */}
        {/* ============================================================== */}
        {activeTab === 'MESSAGEBUS' && (
          <div className="p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(['ALL', 'DATA', 'COMMAND', 'EVENT', 'RISK', 'SYSTEM'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setBusFilter(f)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono border transition ${
                      busFilter === f ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300' : 'bg-[#07090E] border-[#1E293B] text-slate-400'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <button
                onClick={handleReplay}
                disabled={isReplaying || events.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 disabled:opacity-40 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isReplaying ? 'animate-spin' : ''}`} />
                {isReplaying ? 'Replaying...' : 'Deterministic Replay'}
              </button>
            </div>
            <div className="max-h-[460px] overflow-y-auto space-y-1 font-mono text-[11px]">
              {filteredEvents.map((ev) => (
                <div key={ev.seq} className="p-2 rounded bg-[#07090E] border border-[#1E293B] flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 tabular-nums w-12">#{ev.seq}</span>
                  <span className="text-slate-500 tabular-nums">{formatNs(ev.tsNs)}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 text-[10px]">{ev.topic}</span>
                  <span
                    className={`text-[10px] font-bold ${
                      ev.severity === 'SUCCESS'
                        ? 'text-emerald-400'
                        : ev.severity === 'ERROR'
                        ? 'text-rose-400'
                        : ev.severity === 'WARN'
                        ? 'text-amber-400'
                        : 'text-slate-300'
                    }`}
                  >
                    {ev.summary}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 5: RISK & CACHE INSPECTOR                                  */}
        {/* ============================================================== */}
        {activeTab === 'RISK_CACHE' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Risk Audit Logs */}
            <div className="lg:col-span-7 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
              <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">Pre-Trade RiskEngine Audit Log</h2>
              <div className="space-y-2 max-h-[380px] overflow-y-auto font-mono text-[11px]">
                {riskLogs.length === 0 ? (
                  <p className="text-slate-500 text-center py-8">No risk checks logged yet.</p>
                ) : (
                  riskLogs.map((log) => (
                    <div key={log.id} className="p-2.5 rounded-lg bg-[#07090E] border border-[#1E293B]">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-white font-semibold">{log.clientOrderId} · {log.instrumentId}</span>
                        <span className={log.passed ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          {log.passed ? 'PASS' : 'REJECT'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px]">
                        {log.checks.map((c) => (
                          <div key={c.name} className={`p-1 rounded border ${c.ok ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-300' : 'border-rose-500/30 bg-rose-500/10 text-rose-300'}`}>
                            <p className="font-bold">{c.name}</p>
                            <p className="opacity-80">{c.detail}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Live Cache State Inspector */}
            <div className="lg:col-span-5 p-4 rounded-xl bg-[#0D1117] border border-[#1E293B] space-y-3">
              <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-semibold">In-Memory Cache Telemetry</h2>
              <div className="grid grid-cols-2 gap-2.5 font-mono text-xs">
                {[
                  { label: 'Instruments Loaded', val: INSTRUMENTS.length },
                  { label: 'Event Store Size', val: eventLogRef.current.length },
                  { label: 'Cached Orders', val: orders.length },
                  { label: 'Cached Fills', val: fills.length },
                  { label: 'Active Positions', val: Object.keys(positions).length },
                  { label: 'Risk Audit Logs', val: riskLogs.length },
                ].map((item) => (
                  <div key={item.label} className="p-3 rounded-lg bg-[#07090E] border border-[#1E293B]">
                    <p className="text-[10px] text-slate-400 uppercase">{item.label}</p>
                    <p className="text-lg font-bold text-cyan-300 tabular-nums mt-0.5">{item.val}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}