import {
  type BuiltTx,
  deriveScripts,
  type FeeConfig,
  type Listing,
  marketFee,
  type Position,
  toBech32Address,
  type TxWallet,
  type Unlockd,
} from "@unlockd/browser";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  type Cip30Api,
  chooseProvider,
  deployment,
  explorer,
  forgetBlockfrostKey,
  hasSavedKey,
  type InjectedWallet,
  injectedWallets,
  makeUnlockd,
  type ProviderChoice,
  saveBlockfrostKey,
} from "./chain";
import { ADA, ada, adaFigures, date, short } from "./format";
import { StreamBar } from "./StreamBar";

type Tab = "streams" | "market" | "issue";

type TxState =
  | { kind: "idle" }
  | { kind: "working"; step: string }
  | { kind: "done"; hash: string; label: string }
  | { kind: "error"; message: string };

type Load<T> = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; value: T };

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const [tab, setTab] = useState<Tab>("market");
  const [wallet, setWallet] = useState<{ api: Cip30Api; name: string; address: string } | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [tx, setTx] = useState<TxState>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());
  const [refresh, setRefresh] = useState(0);

  const [choice, setChoice] = useState<ProviderChoice | null>(() => chooseProvider());
  const unlockd = useMemo(
    () => (choice ? makeUnlockd(choice.provider, wallet?.api as TxWallet | undefined) : undefined),
    [choice, wallet],
  );

  const [fees, setFees] = useState<Load<FeeConfig>>({ kind: "loading" });
  const [positions, setPositions] = useState<Load<Position[]>>({ kind: "loading" });
  const [listings, setListings] = useState<Load<Listing[]>>({ kind: "loading" });
  const [held, setHeld] = useState<Load<string[]>>({ kind: "loading" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` re-runs the reads
  useEffect(() => {
    if (!unlockd) return;
    setNow(Date.now());
    const read = <T,>(f: () => Promise<T>, set: (l: Load<T>) => void) => {
      set({ kind: "loading" });
      f().then(
        (value) => set({ kind: "ready", value }),
        (err) => set({ kind: "error", message: message(err) }),
      );
    };
    read(() => unlockd.fees(), setFees);
    read(() => unlockd.positions(), setPositions);
    read(() => unlockd.listings(), setListings);
    if (wallet) read(() => unlockd.heldPositionIds(), setHeld);
    else setHeld({ kind: "ready", value: [] });
  }, [unlockd, wallet, refresh]);

  const run = useCallback(
    async (label: string, build: () => Promise<BuiltTx>) => {
      try {
        setTx({ kind: "working", step: "Building the transaction" });
        const built = await build();
        setTx({ kind: "working", step: "Waiting for your wallet signature" });
        await built.sign();
        setTx({ kind: "working", step: "Submitting" });
        await built.submit();
        setTx({ kind: "working", step: `Waiting for ${short(built.txHash)} to land in a block` });
        await built.awaitInclusion({ timeoutMs: 300_000 });
        setTx({ kind: "done", hash: built.txHash, label });
        setRefresh((r) => r + 1);
      } catch (err) {
        setTx({ kind: "error", message: message(err) });
      }
    },
    [],
  );

  async function connect(w: InjectedWallet) {
    setWalletError(null);
    try {
      const api = await w.enable();
      const networkId = await api.getNetworkId();
      if (networkId !== 0) {
        setWalletError(`${w.name} is on mainnet. Switch it to the preprod testnet and connect again.`);
        return;
      }
      const raw = await api.getChangeAddress();
      setWallet({ api, name: w.name, address: toBech32Address(raw) });
    } catch (err) {
      setWalletError(`${w.name} refused the connection: ${message(err)}`);
    }
  }

  if (deployment && !choice) {
    return (
      <Shell wallet={null} onConnect={connect} walletError={null}>
        <KeyForm
          onSave={(key) => {
            saveBlockfrostKey(key);
            setChoice(chooseProvider());
          }}
        />
      </Shell>
    );
  }

  if (!deployment || !unlockd) {
    return (
      <Shell wallet={null} onConnect={connect} walletError={null}>
        <section className="notice" aria-live="polite">
          <h2>No preprod deployment found</h2>
          <p>
            This build has no <code>deployments/preprod.json</code>. Run{" "}
            <code>just -f off-chain/Justfile cli deploy</code> and rebuild.
          </p>
        </section>
      </Shell>
    );
  }

  const busy = tx.kind === "working";

  return (
    <Shell wallet={wallet} onConnect={connect} walletError={walletError}>
      <section className="intro">
        <h1>Sell a vesting stream before it unlocks.</h1>
        <p>
          Unlockd locks ada on a linear schedule with the ContractsLibrary vesting contract and mints a
          holder token for it. Whoever holds the token claims the stream, and can list it for sale at
          any point of the schedule.
        </p>
      </section>

      <TxBanner tx={tx} onDismiss={() => setTx({ kind: "idle" })} />

      <div className="tabs" role="tablist" aria-label="Unlockd sections">
        {(
          [
            ["streams", "Your streams"],
            ["market", "Market"],
            ["issue", "Issue a stream"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            className={tab === id ? "tab active" : "tab"}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <section id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
        {tab === "streams" && (
          <Streams
            wallet={wallet}
            positions={positions}
            held={held}
            listings={listings}
            now={now}
            busy={busy}
            onClaim={(id) => run("Claim", () => unlockd.claim(id))}
            onList={(id, price) => run("Listing", () => unlockd.list(id, price))}
            onDelist={(l) => run("Delisting", () => unlockd.delist(l))}
          />
        )}
        {tab === "market" && (
          <Market
            wallet={wallet}
            positions={positions}
            listings={listings}
            fees={fees}
            now={now}
            busy={busy}
            onBuy={(l) => run("Purchase", () => unlockd.buy(l))}
            onDelist={(l) => run("Delisting", () => unlockd.delist(l))}
          />
        )}
        {tab === "issue" && (
          <Issue
            wallet={wallet}
            fees={fees}
            busy={busy}
            onIssue={(input) =>
              run("Issue", async () => (await unlockd.mintPosition(input)).built)
            }
          />
        )}
      </section>

      <Protocol
        unlockd={unlockd}
        fees={fees}
        providerLabel={choice?.label ?? ""}
        onForgetKey={
          hasSavedKey()
            ? () => {
                forgetBlockfrostKey();
                setChoice(chooseProvider());
              }
            : undefined
        }
      />
    </Shell>
  );
}

function Shell(props: {
  wallet: { name: string; address: string } | null;
  onConnect: (w: InjectedWallet) => void;
  walletError: string | null;
  children: React.ReactNode;
}) {
  const [wallets, setWallets] = useState<InjectedWallet[]>([]);
  const connected = props.wallet !== null;
  useEffect(() => {
    // Wallet extensions inject themselves after load, some of them late:
    // keep looking every 2 seconds until a wallet is connected.
    if (connected) return;
    const scan = () =>
      setWallets((prev) => {
        const next = injectedWallets();
        return next.map((w) => w.key).join() === prev.map((w) => w.key).join() ? prev : next;
      });
    const first = setTimeout(scan, 300);
    const again = setInterval(scan, 2000);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, [connected]);
  return (
    <>
      <header className="top">
        <div className="brand">
          <span className="wordmark">Unlockd</span>
          <span className="network">Cardano preprod</span>
        </div>
        <div className="wallet">
          {props.wallet ? (
            <span className="wallet-connected" title={props.wallet.address}>
              {props.wallet.name} connected
            </span>
          ) : wallets.length === 0 ? (
            <span className="muted">No CIP-30 wallet found. Install Eternl or Lace set to preprod.</span>
          ) : (
            wallets.map((w) => (
              <button key={w.key} type="button" className="button secondary" onClick={() => props.onConnect(w)}>
                Connect {w.name}
              </button>
            ))
          )}
        </div>
      </header>
      {props.walletError && (
        <p className="error-line" role="alert">
          {props.walletError}
        </p>
      )}
      <main>{props.children}</main>
      <footer className="foot">
        <span>Built by SINGKAL ABADI for the Cardano DevX Hackathon.</span>
        <a href="https://github.com/xhanny6969/singkal-defi">Source code on GitHub</a>
      </footer>
    </>
  );
}

function KeyForm({ onSave }: { onSave: (key: string) => void }) {
  const [key, setKey] = useState("");
  const valid = /^preprod[A-Za-z0-9]{20,}$/.test(key.trim());
  return (
    <section className="notice">
      <h1>Connect this page to preprod</h1>
      <p>
        This hosted copy has no chain provider of its own. Paste a Blockfrost project id for the
        preprod network (free at blockfrost.io). It is kept in this browser only and sent to
        Blockfrost alone. Running <code>just frontend</code> locally needs no key.
      </p>
      <form
        className="issue-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSave(key);
        }}
      >
        <label htmlFor="bf-key">Blockfrost preprod project id</label>
        <input
          id="bf-key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="preprod…"
          autoComplete="off"
          spellCheck={false}
        />
        {key !== "" && !valid && (
          <p className="error-line">A preprod project id starts with "preprod" followed by letters and digits.</p>
        )}
        <button type="submit" className="button primary" disabled={!valid}>
          Save key and load the protocol
        </button>
      </form>
    </section>
  );
}

function TxBanner({ tx, onDismiss }: { tx: TxState; onDismiss: () => void }) {
  if (tx.kind === "idle") return null;
  return (
    <div className={`tx tx-${tx.kind}`} role={tx.kind === "error" ? "alert" : "status"} aria-live="polite">
      {tx.kind === "working" && <span>{tx.step} …</span>}
      {tx.kind === "done" && (
        <span>
          {tx.label} confirmed:{" "}
          <a href={explorer.tx(tx.hash)} target="_blank" rel="noreferrer">
            {short(tx.hash, 10, 8)}
          </a>
        </span>
      )}
      {tx.kind === "error" && <span>Transaction failed: {tx.message}</span>}
      {tx.kind !== "working" && (
        <button type="button" className="link-button" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}

function LoadState<T>({ load, empty, children }: { load: Load<T>; empty: string; children: (v: T) => React.ReactNode }) {
  if (load.kind === "loading") return <p className="muted">Reading the chain …</p>;
  if (load.kind === "error") return <p className="error-line">Could not read the chain: {load.message}</p>;
  const v = load.value;
  if (Array.isArray(v) && v.length === 0) return <p className="empty">{empty}</p>;
  return <>{children(v)}</>;
}

function Figures({ p, now }: { p: Position; now: number }) {
  const f = adaFigures(p, now);
  return (
    <dl className="figures">
      <div>
        <dt>Total stream</dt>
        <dd>{ada(f.total)}</dd>
      </div>
      <div>
        <dt>Claimable now</dt>
        <dd>{ada(f.claimable)}</dd>
      </div>
      <div>
        <dt>Still locked</dt>
        <dd>{ada(f.locked)}</dd>
      </div>
      <div>
        <dt>Issuer can recover after</dt>
        <dd>{date(p.datum.recoveryTime)}</dd>
      </div>
    </dl>
  );
}

function Streams(props: {
  wallet: { address: string } | null;
  positions: Load<Position[]>;
  held: Load<string[]>;
  listings: Load<Listing[]>;
  now: number;
  busy: boolean;
  onClaim: (id: string) => void;
  onList: (id: string, price: bigint) => void;
  onDelist: (l: Listing) => void;
}) {
  if (!props.wallet) return <p className="empty">Connect a preprod wallet to see the streams you hold.</p>;
  const mine =
    props.listings.kind === "ready"
      ? props.listings.value.filter((l) => l.datum.payout === props.wallet?.address)
      : [];
  return (
    <>
      <h2>Streams you hold</h2>
      <LoadState load={props.held} empty="You hold no stream yet. Issue one, or buy one on the market.">
        {(ids) => (
          <LoadState load={props.positions} empty="No live streams on chain.">
            {(positions) => (
              <ul className="rows">
                {positions
                  .filter((p) => ids.includes(p.id))
                  .map((p) => (
                    <HeldRow key={p.id} p={p} {...props} />
                  ))}
              </ul>
            )}
          </LoadState>
        )}
      </LoadState>
      {mine.length > 0 && (
        <>
          <h2>Your listings</h2>
          <ul className="rows">
            {mine.map((l) => (
              <li key={l.datum.positionId} className="row">
                <div className="row-head">
                  <span className="title">Stream {short(l.datum.positionId)}</span>
                  <span>Listed at {ada(l.datum.price)}</span>
                </div>
                <button type="button" className="button secondary" disabled={props.busy} onClick={() => props.onDelist(l)}>
                  Withdraw listing
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function HeldRow(props: {
  p: Position;
  now: number;
  busy: boolean;
  onClaim: (id: string) => void;
  onList: (id: string, price: bigint) => void;
}) {
  const { p, now } = props;
  const [price, setPrice] = useState("");
  const f = adaFigures(p, now);
  const priceId = `price-${p.id}`;
  const parsed = Number(price);
  const valid = price !== "" && Number.isFinite(parsed) && parsed > 1;
  return (
    <li className="row">
      <div className="row-head">
        <span className="title">Stream {short(p.id)}</span>
        <span className="muted">ends {date(p.datum.endTime)}</span>
      </div>
      <StreamBar position={p} now={now} />
      <Figures p={p} now={now} />
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={props.busy || (f.claimable === 0n && now < p.datum.endTime)}
          onClick={() => props.onClaim(p.id)}
        >
          {now >= p.datum.endTime ? "Claim everything and close" : `Claim ${ada(f.claimable)}`}
        </button>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) props.onList(p.id, BigInt(Math.round(parsed * 1e6)));
          }}
        >
          <label htmlFor={priceId}>Sale price (ada)</label>
          <input
            id={priceId}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="e.g. 45"
          />
          <button type="submit" className="button secondary" disabled={props.busy || !valid}>
            List for sale
          </button>
        </form>
      </div>
    </li>
  );
}

function Market(props: {
  wallet: { address: string } | null;
  positions: Load<Position[]>;
  listings: Load<Listing[]>;
  fees: Load<FeeConfig>;
  now: number;
  busy: boolean;
  onBuy: (l: Listing) => void;
  onDelist: (l: Listing) => void;
}) {
  return (
    <>
      <h2>Streams for sale</h2>
      <LoadState load={props.listings} empty="Nothing is listed right now.">
        {(listings) => (
          <LoadState load={props.positions} empty="No live streams on chain.">
            {(positions) => (
              <ul className="rows">
                {listings.map((l) => {
                  const p = positions.find((x) => x.id === l.datum.positionId);
                  const own = props.wallet?.address === l.datum.payout;
                  const fee = props.fees.kind === "ready" ? marketFee(props.fees.value, l.datum.price) : undefined;
                  return (
                    <li key={`${l.utxo.txHash}#${l.utxo.outputIndex}`} className="row">
                      <div className="row-head">
                        <span className="title">Stream {short(l.datum.positionId)}</span>
                        <span className="price">{ada(l.datum.price)}</span>
                      </div>
                      {p ? (
                        <>
                          <StreamBar position={p} now={props.now} />
                          <Figures p={p} now={props.now} />
                        </>
                      ) : (
                        <p className="error-line">The stream behind this listing is no longer live; buying it would fail on chain.</p>
                      )}
                      <p className="muted">
                        Seller receives {fee !== undefined ? ada(l.datum.price - fee) : "…"}, protocol fee{" "}
                        {fee !== undefined ? ada(fee) : "…"}.
                      </p>
                      <div className="actions">
                        {own ? (
                          <button type="button" className="button secondary" disabled={props.busy} onClick={() => props.onDelist(l)}>
                            Withdraw listing
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="button primary"
                            disabled={props.busy || !props.wallet || !p}
                            onClick={() => props.onBuy(l)}
                          >
                            {props.wallet ? `Buy this stream for ${ada(l.datum.price)}` : "Connect a wallet to buy"}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </LoadState>
        )}
      </LoadState>
    </>
  );
}

function Issue(props: {
  wallet: { address: string } | null;
  fees: Load<FeeConfig>;
  busy: boolean;
  onIssue: (input: Parameters<Unlockd["mintPosition"]>[0]) => void;
}) {
  const [amount, setAmount] = useState("100");
  const [minutes, setMinutes] = useState("60");
  const [recoveryDays, setRecoveryDays] = useState("30");
  const [holder, setHolder] = useState("");

  const a = Number(amount);
  const m = Number(minutes);
  const r = Number(recoveryDays);
  const valid = a >= 1 && m >= 1 && r >= 1 && (holder === "" || holder.startsWith("addr_test1"));

  return (
    <>
      <h2>Issue a stream</h2>
      <p className="muted">
        The ada is locked in the ContractsLibrary linear vesting contract from the moment the
        transaction lands. The holder token goes to the address below (your wallet if empty).
      </p>
      <form
        className="issue-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          const start = Date.now();
          const end = start + m * 60_000;
          props.onIssue({
            assets: [{ policyId: "", assetName: "", total: BigInt(Math.round(a * 1e6)) }],
            startTime: start,
            endTime: end,
            recoveryTime: end + r * 86_400_000,
            holder: holder || undefined,
          });
        }}
      >
        <label htmlFor="amount">Amount to vest (ada)</label>
        <input id="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <label htmlFor="minutes">Vesting length (minutes)</label>
        <input id="minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        <label htmlFor="recovery">Days after the end before you can recover unclaimed ada</label>
        <input id="recovery" inputMode="numeric" value={recoveryDays} onChange={(e) => setRecoveryDays(e.target.value)} />
        <label htmlFor="holder">Holder address (optional, preprod)</label>
        <input id="holder" value={holder} onChange={(e) => setHolder(e.target.value.trim())} placeholder="addr_test1…" />
        <p className="muted">
          Mint fee: {props.fees.kind === "ready" ? ada(props.fees.value.mintFee) : "reading …"}, paid to the
          protocol treasury. The vested ada also covers the ledger's minimum for the lock; streams under{" "}
          {ada(2n * ADA)} are topped up to it.
        </p>
        <button type="submit" className="button primary" disabled={props.busy || !valid || !props.wallet}>
          {props.wallet ? "Issue stream" : "Connect a wallet to issue"}
        </button>
      </form>
    </>
  );
}

function Protocol({
  unlockd,
  fees,
  providerLabel,
  onForgetKey,
}: {
  unlockd: Unlockd;
  fees: Load<FeeConfig>;
  providerLabel: string;
  onForgetKey?: () => void;
}) {
  const s = useMemo(() => deriveScripts(unlockd.deployment), [unlockd]);
  const rows: [string, string, string][] = [
    ["Vesting script (ContractsLibrary)", s.vestingAddress, explorer.address(s.vestingAddress)],
    ["Position policy id (our script)", s.positionHash, explorer.policy(s.positionHash)],
    ["Market script (our script)", s.marketAddress, explorer.address(s.marketAddress)],
    ["Fee settings (ContractsLibrary)", s.settingsAddress, explorer.address(s.settingsAddress)],
  ];
  return (
    <section className="protocol" aria-labelledby="protocol-title">
      <h2 id="protocol-title">Protocol on preprod</h2>
      <table>
        <tbody>
          {rows.map(([label, value, href]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>
                <a href={href} target="_blank" rel="noreferrer">
                  {short(value, 14, 10)}
                </a>
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row">Fees</th>
            <td>
              {fees.kind === "ready"
                ? `${ada(fees.value.mintFee)} per stream, ${Number(fees.value.marketFeeBps) / 100}% per sale (at least ${ada(fees.value.minMarketFee)})`
                : fees.kind === "error"
                  ? "could not be read"
                  : "reading …"}
            </td>
          </tr>
          <tr>
            <th scope="row">Chain provider</th>
            <td>
              {providerLabel}
              {onForgetKey && (
                <>
                  {" "}
                  <button type="button" className="link-button" onClick={onForgetKey}>
                    Forget the saved key
                  </button>
                </>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
