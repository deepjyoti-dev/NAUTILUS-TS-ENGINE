**NAUTILUS // TS-ENGINE

Production-grade TypeScript & React deterministic event-driven trading engine inspired by nautechsystems/nautilus_trader. Run the exact same strategy logic in both BACKTEST (reproducible nanosecond clock) and LIVE streaming modes.

✨ Key Features

⚙️ Kernel Lifecycle State Machine: Full institutional state transitions (PRE_INITIALIZED → READY → STARTING → RUNNING → STOPPING → STOPPED → FAULTED → RESETTING).

⏱️ Deterministic Nanosecond Clock & PRNG: BACKTEST mode uses a seeded Mulberry32 PRNG and monotonic BigInt nanosecond timestamps so every run and replay is 100% reproducible.

📡 Event-Sourced MessageBus & Replay: Inspect categorized bus topics (DATA, COMMAND, EVENT, RISK, SYSTEM) and trigger one-click Deterministic Replay to step through historical events.

📊 Multi-Asset, Multi-Venue L2 Order Books: Real-time depth ladder with spread, mid/mark price, and cumulative size bars across:

BTCUSDT-PERP.BINANCE (Crypto Perp)

ETHUSDT-PERP.OKX (Crypto Perp)

NVDA.NASDAQ (US Equity)

RELIANCE.NSE (Indian Equity)

EUR/USD.FXCM (FX)

🛡️ Pre-Trade RiskEngine: Every order (manual or strategy-generated) passes four strict checks before hitting the matching engine:

MAX_NOTIONAL

MAX_POSITION_SIZE

MARGIN_UTILIZATION

FAT_FINGER_COLLAR

⚡ Advanced Order Entry: Supports MARKET, LIMIT, STOP_MARKET, STOP_LIMIT, and ICEBERG orders with Time-In-Force (GTC, IOC, FOK, DAY, GTD), Post-Only, Reduce-Only, and OCO / OTO contingencies.

🧠 Built-in Strategy Runner & TypeScript Inspector: Toggle and inspect copyable TypeScript strategy code right inside the terminal:

EMA_CROSS (Fast 9 / Slow 21 crossover)

MARKET_MAKER (Avellaneda-Stoikov inspired post-only quoting)

SPREAD_ARB (Cross-venue BTC/ETH z-score mean reversion)

📈 Real-Time Portfolio & Equity Curve: Live mark-to-market unrealized/realized PnL, max drawdown tracking, and in-memory cache telemetry.

🏗️ Architecture

┌─────────────────────────────────────────────────────────────┐
│                    NAUTILUS // TS-ENGINE                    │
├──────────────┬───────────────────────────┬──────────────────┤
│ Kernel &     │   Deterministic Event     │   In-Memory      │
│ Lifecycle    │       MessageBus          │     Cache        │
│ StateMachine │ (BigInt ns + SEQ #1..N)   │ (Orders/Fills/   │
│              │                           │  Positions/L2)   │
└──────┬───────┴─────────────┬─────────────┴────────┬─────────┘
       │                     │                      │
       ▼                     ▼                      ▼
┌──────────────┐     ┌──────────────┐       ┌─────────────────┐
│  Strategy    │────▶│  Pre-Trade   │──────▶│ Matching Engine │
│   Runner     │     │  RiskEngine  │       │  & Accounting   │
└──────────────┘     └──────────────┘       └─────────────────┘


🚀 Quick Start

This project is packaged as a single, self-contained React + TypeScript component (NautilusEngine.tsx) with zero external backend required.

1. Drop into any Vite / React + Tailwind project

npm create vite@latest nautilus-ts-engine -- --template react-ts
cd nautilus-ts-engine
npm install lucide-react


2. Add Tailwind CSS (if not already configured)

Follow the Tailwind CSS Vite guide, then copy NautilusEngine.tsx into src/App.tsx.

3. Run locally

npm run dev


🛠️ Tech Stack

UI Framework: React 18+ with TypeScript (strict domain models)

Styling: Tailwind CSS (institutional dark theme)

Icons: Lucide React

Math & Determinism: BigInt nanosecond timestamps & Mulberry32 seeded PRNG

⚠️ Disclaimer

This project is an educational and portfolio-grade simulation engine inspired by nautilus_trader. It does not connect to real brokerage accounts or execute live financial transactions.

📄 License

This project is open source and available under the MIT License.**
