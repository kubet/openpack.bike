// Account & friends: sign in with an emailed code (no password), then lifetime progress, the rider's
// friend code, friends (and who is riding now), and rides the account keeps. Riding never needs it.
// The same content is the profile's Account tab (AccountPanel); during a ride it opens as this dialog.
import { useEffect, useRef, useState } from "react";
import { climb as toClimb, climbUnit, distance as toDistance, distanceUnit, useUnits, type Units } from "../units";
import { createPortal } from "react-dom";
import { useModalFocus } from "./useModalFocus";
import { useGame } from "../store";
import { useRideSave, formatRideTime } from "./RideSave";
import { acceptFriend, accountRides, addFriend, addOutdoorRide, connectIntervals, deleteAccount, connectedApps, disconnectApp, finishSignIn, friendList, joinable, refreshAccount, removeFriend, signInWithGoogle, signOut, startSignIn, useAccount, STRAVA_CONNECT_URL, type AppState, type FriendList, type ServerRide, type UploadStatus } from "../account";

export function AccountDialog({ close, notice }: { close: () => void; notice?: { text: string; error?: boolean } }) {
  const ref = useModalFocus(close), account = useAccount();
  const signedIn = account.status === "signedIn";
  return createPortal(<div className="setup-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <section ref={ref} className="setup-dialog account-dialog" role="dialog" aria-modal="true" aria-label="Account and friends">
      <header>
        <div>
          <span className="setup-eyebrow">{signedIn ? `${account.user!.tier === "paid" ? "Paid" : "Free"} account · ${account.user!.email}` : "Account"}</span>
          <h2>{signedIn ? account.user!.name : "Keep your rides"}</h2>
        </div>
        <button type="button" data-dialog-close className="setup-close" aria-label="Close account" onClick={close}><span aria-hidden="true">✕</span></button>
      </header>
      <div className="setup-dialog-body">
        <AccountPanel notice={notice} close={close} />
      </div>
      <footer className="setup-dialog-footer">
        {signedIn ? <button type="button" className="setup-text-button" onClick={signOut}>Sign out</button> : <span />}
        <button type="button" className="setup-primary" onClick={close}>Done</button>
      </footer>
    </section>
  </div>, document.body);
}

/** Signing in, or the signed-in account: progress, totals, friends, apps, the rides it keeps.
 *  `close`: leave this view (joining a friend's ride starts one). */
export function AccountPanel({ close, notice }: { close: () => void; notice?: { text: string; error?: boolean } }) {
  const account = useAccount();
  return <>
    {account.status === "checking" && <p className="ride-save-note">Checking your account…</p>}
    {account.status === "offline" && <div className="account-offline">
      <p className="ride-save-note" data-error="true">Accounts are offline right now. Riding still works.</p>
      <button type="button" className="setup-text-button" onClick={refreshAccount}>Try again</button>
    </div>}
    {notice && <p className="ride-save-note" role={notice.error ? "alert" : "status"} data-error={!!notice.error}>{notice.text}</p>}
    {account.status === "guest" && <SignIn />}
    {account.status === "signedIn" && <SignedIn close={close} />}
  </>;
}

function SignIn() {
  const myName = useGame(g => g.myName);
  const [email, setEmail] = useState(""), [code, setCode] = useState(""), [sent, setSent] = useState(false), [devCode, setDevCode] = useState<string>();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const google = useAccount(a => !!a.signIn?.google), googleError = useAccount(a => a.googleError), emailCodes = useAccount(a => a.signIn?.email !== false);
  const send = async () => {
    setBusy(true); setError("");
    const res = await startSignIn(email);
    setBusy(false);
    if (!res.ok) { setError(res.message); return; }
    setSent(true); setCode(""); setDevCode(res.devCode);
  };
  const verify = async () => {
    setBusy(true); setError("");
    const res = await finishSignIn(email, code, myName);
    setBusy(false);
    if (!res.ok) setError(res.message);
  };
  return <div className="account-signin">
    <ul className="account-pitch">
      <li><strong>Rides on any device.</strong> Saved rides go to your account and stay 60 days.</li>
      <li><strong>Progress for good.</strong> Every kilometre and metre climbed adds up, and never resets.</li>
      <li><strong>Friends.</strong> See who is riding and join them.</li>
    </ul>
    <p className="ride-save-note">No password: {google && emailCodes ? "continue with Google, or we email you a 6-digit code" : google ? "continue with Google" : "we email you a 6-digit code"}. Riding without an account stays free.</p>
    {google && !sent && <div className="account-form">
      <button type="button" className="account-google" onClick={signInWithGoogle}>Continue with Google</button>
      {googleError && <p className="ride-save-note" role="alert" data-error="true">{googleError}</p>}
    </div>}
    {!emailCodes ? null : !sent ? <form className="account-form" onSubmit={e => { e.preventDefault(); send(); }}>
      <label className="route-field">Email
        <input type="email" autoComplete="email" inputMode="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" data-modal-initial />
      </label>
      <button type="submit" className="setup-primary" disabled={busy || !email.includes("@")}>{busy ? "Sending…" : "Email me a code"}</button>
    </form> : <form className="account-form" onSubmit={e => { e.preventDefault(); verify(); }}>
      <label className="route-field">Code sent to {email}
        <input className="account-code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" autoFocus />
      </label>
      <button type="submit" className="setup-primary" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Sign in"}</button>
      <div className="account-row">
        <button type="button" className="setup-text-button" onClick={() => { setSent(false); setError(""); }}>Use another email</button>
        <button type="button" className="setup-text-button" disabled={busy} onClick={send}>Send a new code</button>
      </div>
      {devCode && <p className="ride-save-note">Development server: your code is <b>{devCode}</b>.</p>}
    </form>}
    {error && <p className="ride-save-note" role="alert" data-error="true">{error}</p>}
    <p className="ride-save-note account-legal">openpack is in beta. Signing in, you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</p>
  </div>;
}

/** A distance in the rider's units: 0.1 below 100, whole above. */
const dist = (m: number, units: Units) => { const d = toDistance(m, units); return d.toFixed(d < 100 ? 1 : 0); };

function SignedIn({ close }: { close: () => void }) {
  const units = useUnits(s => s.units);
  const { user, plan, totals, progress } = useAccount();
  const outdoorInput = useRef<HTMLInputElement>(null), [outdoorNote, setOutdoorNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [friends, setFriends] = useState<FriendList | null>(null), [rides, setRides] = useState<{ rides: ServerRide[]; uploads: Record<string, UploadStatus[]> } | null>(null), [routes, setRoutes] = useState<Record<string, string>>({});
  const [code, setCode] = useState(""), [note, setNote] = useState<{ text: string; error?: boolean } | null>(null), [copied, setCopied] = useState(false);
  const saver = useRideSave();
  const reload = () => friendList().then(setFriends);
  useEffect(() => {
    reload(); accountRides().then(setRides);
    fetch("/api/maps").then(r => r.json()).then((j: { maps?: { name: string; title: string }[] }) => setRoutes(Object.fromEntries((j.maps ?? []).map(m => [m.name, m.title])))).catch(() => {});
    const id = setInterval(reload, 15000);
    return () => clearInterval(id);
  }, []);
  const add = async () => {
    const res = await addFriend(code);
    if (!res.ok) { setNote({ text: res.message, error: true }); return; }
    setCode(""); setNote({ text: res.status === "friends" ? `You and ${res.rider.name} are friends.` : `Asked ${res.rider.name}. You'll be friends when they accept.` });
    reload();
  };
  const act = async (work: Promise<string | null>) => { const problem = await work; if (problem) setNote({ text: problem, error: true }); reload(); };
  // Joining a friend leaves this ride (kept first, as choosing a route does) and starts next to them,
  // in their room when it is a private one.
  const join = async (f: FriendList["friends"][number]) => {
    if (saver.unsaved && !await saver.save()) return;
    close();
    const params = new URLSearchParams({ map: f.riding!, near: f.id });
    if (f.ridingRoom) params.set("room", f.ridingRoom);
    location.assign(`/play?${params}`);
  };
  const copy = () => navigator.clipboard?.writeText(user!.friendCode).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  return <div className="account-signed">
    {progress && <section className="account-progress" aria-label="Progress">
      <div className="account-level"><strong>Level {progress.level}</strong><span title={`${units === "imperial" ? "16 XP a mile, 3 per 10 ft climbed" : "10 XP a kilometre, 1 a metre climbed"}, and a route's worth again the first time you ride it whole`}>{progress.xp.toLocaleString()} XP{progress.nextLevelXp ? ` · ${(progress.nextLevelXp - progress.xp).toLocaleString()} to level ${progress.level + 1}` : " · top level"}{progress.streakWeeks >= 2 ? ` · ${progress.streakWeeks}-week streak` : ""}</span></div>
      <span className="account-xp" role="progressbar" aria-label="Progress to the next level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.nextLevelXp ? Math.round((progress.xp - progress.levelXp) / (progress.nextLevelXp - progress.levelXp) * 100) : 100}><i style={{ width: `${progress.nextLevelXp ? (progress.xp - progress.levelXp) / (progress.nextLevelXp - progress.levelXp) * 100 : 100}%` }} /></span>
      {/* The badges earned, and the next one to earn (not the whole list, mostly greyed). */}
      {(() => { const earned = progress.badges.filter(b => b.earned), next = progress.badges.find(b => !b.earned);
        return (earned.length > 0 || next) && <ul className="account-badges">
          {earned.map(b => <li key={b.id} data-earned title={b.detail}>{b.name}</li>)}
          {next && <li className="account-badge-next" title={next.detail}>Next: {next.name} · {next.detail.toLowerCase()}</li>}
        </ul>; })()}
    </section>}
    {totals && <dl className="ride-pause-stats account-totals">
      <div><dt>Rides</dt><dd>{totals.rides}</dd></div>
      <div><dt>Distance</dt><dd>{dist(totals.distanceMeters, units)}<small>{distanceUnit(units)}</small></dd></div>
      <div><dt>Climbed</dt><dd>{Math.round(toClimb(totals.climbMeters, units))}<small>{climbUnit(units)}</small></dd></div>
      <div><dt>Time</dt><dd>{formatRideTime(totals.movingSeconds)}</dd></div>
    </dl>}

    <section className="account-section" aria-label="Friends">
      <h3>Friends</h3>
      <p className="account-code">Your code <strong>{user!.friendCode}</strong>
        <button type="button" className="setup-text-button" onClick={copy}>{copied ? "Copied" : "Copy"}</button></p>
      <form className="account-add" onSubmit={e => { e.preventDefault(); add(); }}>
        <input aria-label="A friend's code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="Friend code, e.g. K7Q2-9XMD" maxLength={9} autoComplete="off" spellCheck={false} />
        <button type="submit" className="setup-primary" disabled={code.replace("-", "").length < 8}>Add</button>
      </form>
      {note && <p className="ride-save-note" role={note.error ? "alert" : undefined} data-error={!!note.error}>{note.text}</p>}
      {friends && <ul className="account-list">
        {friends.incoming.map(f => <li key={f.id}><span><b>{f.name}</b><small>wants to be friends</small></span>
          <button type="button" className="setup-text-button" onClick={() => act(acceptFriend(f.id))}>Accept</button>
          <button type="button" className="setup-text-button" onClick={() => act(removeFriend(f.id))}>Decline</button></li>)}
        {friends.friends.map(f => <li key={f.id} data-riding={!!f.riding}><span><b>{f.name}</b><small>{f.riding ? `Riding ${routes[f.riding] ?? "now"}${f.ridingPrivate ? " · private ride" : ""}` : "Not riding"}</small></span>
          {joinable(f) && <button type="button" className="setup-text-button" onClick={() => join(f)}>Join</button>}
          <button type="button" className="setup-text-button" onClick={() => act(removeFriend(f.id))}>Remove</button></li>)}
        {friends.outgoing.map(f => <li key={f.id}><span><b>{f.name}</b><small>asked · waiting</small></span>
          <button type="button" className="setup-text-button" onClick={() => act(removeFriend(f.id))}>Cancel</button></li>)}
      </ul>}
    </section>

    <section className="account-section" aria-label="Rides in your account">
      <h3>Rides <button type="button" className="setup-text-button" onClick={() => outdoorInput.current?.click()}>Add an outdoor ride (.fit)</button></h3>
      <input ref={outdoorInput} type="file" accept=".fit" hidden onChange={async e => { const file = e.target.files?.[0]; e.target.value = ""; if (!file) return; const problem = await addOutdoorRide(file); setOutdoorNote(problem ? { text: problem, error: true } : { text: "Added: it counts toward your totals and streak." }); accountRides().then(setRides); }} />
      {outdoorNote && <p className="ride-save-note" role={outdoorNote.error ? "alert" : "status"} data-error={!!outdoorNote.error}>{outdoorNote.text}</p>}
      {rides && (rides.rides.length ? <ul className="account-list">
        {rides.rides.slice(0, 8).map(r => <li key={r.id}><span><b>{r.routeName}</b><small>{new Date(r.startedAt).toLocaleDateString()} · {dist(r.distanceMeters, units)} {distanceUnit(units)} · {formatRideTime(r.movingSeconds)}{r.expiresAt ? ` · kept until ${new Date(r.expiresAt).toLocaleDateString()}` : ""}</small>
            {!!rides.uploads[r.id]?.length && <small className="account-uploads">{rides.uploads[r.id].map(u => <i key={u.provider} data-status={u.status} title={u.error}>{APP_NAMES[u.provider] ?? u.provider} {u.status === "done" ? "✓" : u.status === "pending" ? "· sending" : "· failed"}</i>)}</small>}</span>
          <a className="setup-text-button" href={`/api/v1/me/rides/${r.id}/fit`} download>.FIT</a></li>)}
      </ul> : <p className="ride-save-note">Save a ride from the pause menu and it lands here.</p>)}
      {plan && <p className="ride-save-note">{plan.rideDays ? `Kept ${plan.rideDays} days${plan.maxRides ? `, up to ${plan.maxRides}` : ""}; your totals for good.` : "Kept for good."}</p>}
    </section>

    <ConnectedApps />
    <DeleteAccount email={user!.email} />
  </div>;
}

const APP_NAMES: Record<string, string> = { strava: "Strava", intervals: "intervals.icu" };

/** Apps finished rides go to by themselves: Strava (its sign-in) and intervals.icu (athlete id + API key). */
function ConnectedApps() {
  const [apps, setApps] = useState<Record<"strava" | "intervals", AppState> | null>(null);
  const [athlete, setAthlete] = useState(""), [key, setKey] = useState(""), [busy, setBusy] = useState(false), [note, setNote] = useState<{ text: string; error?: boolean } | null>(null), [linking, setLinking] = useState(false);
  const load = () => connectedApps().then(setApps);
  useEffect(() => { load(); }, []);
  const link = async () => {
    setBusy(true); setNote(null);
    const problem = await connectIntervals(athlete, key);
    setBusy(false);
    if (problem) { setNote({ text: problem, error: true }); return; }
    setKey(""); setNote({ text: "Connected: your finished rides on a trainer or power meter go to intervals.icu." }); load();
  };
  const unlink = async (provider: "strava" | "intervals") => { const problem = await disconnectApp(provider); if (problem) setNote({ text: problem, error: true }); load(); };
  if (!apps) return null;
  return <section className="account-section" aria-label="Connected apps">
    <h3>Connected apps</h3>
    <ul className="account-list">
      {/* (Strava only where this server has a Strava app.) */}
      {(apps.strava.connected || apps.strava.available) && <li><span><b>Strava</b><small>{apps.strava.connected ? `Connected as ${apps.strava.account}` : "Finished rides go there by themselves"}</small></span>
        {apps.strava.connected ? <button type="button" className="setup-text-button" onClick={() => unlink("strava")}>Disconnect</button>
          : <a className="setup-text-button" href={STRAVA_CONNECT_URL}>Connect</a>}</li>}
      <li><span><b>intervals.icu</b><small>{apps.intervals.connected ? `Connected as ${apps.intervals.account}` : linking ? "Athlete id and API key: intervals.icu → Settings → Developer" : "Finished rides go there; its planned workouts come here"}</small></span>
        {apps.intervals.connected ? <button type="button" className="setup-text-button" onClick={() => unlink("intervals")}>Disconnect</button>
          : !linking && <button type="button" className="setup-text-button" onClick={() => setLinking(true)}>Connect</button>}</li>
    </ul>
    {!apps.intervals.connected && linking && <form className="account-add account-apps" onSubmit={e => { e.preventDefault(); link(); }}>
      <input aria-label="intervals.icu athlete id" value={athlete} onChange={e => setAthlete(e.target.value.trim())} placeholder="Athlete id (i12345)" autoComplete="off" spellCheck={false} />
      <input aria-label="intervals.icu API key" value={key} onChange={e => setKey(e.target.value.trim())} placeholder="API key" type="password" autoComplete="off" />
      <button type="submit" className="setup-primary" disabled={busy || !athlete || key.length < 8}>{busy ? "Checking…" : "Connect"}</button>
    </form>}
    {note && <p className="ride-save-note" role={note.error ? "alert" : "status"} data-error={!!note.error}>{note.text}</p>}
  </section>;
}

/** Deleting the account: everything it keeps goes, after the rider types their email. */
function DeleteAccount({ email }: { email: string }) {
  const [open, setOpen] = useState(false), [typed, setTyped] = useState(""), [problem, setProblem] = useState("");
  if (!open) return <p className="account-delete"><button type="button" className="setup-text-button" onClick={() => setOpen(true)}>Delete my account…</button></p>;
  return <form className="account-delete-form" onSubmit={async e => { e.preventDefault(); setProblem((await deleteAccount(typed)) ?? ""); }}>
    <p>This deletes your account, the rides it keeps, your totals, friends and connected apps. Rides saved in this browser stay. Type <b>{email}</b> to confirm.</p>
    <div className="account-add"><input aria-label="Your email, to confirm" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
      <button type="submit" className="setup-primary account-danger" disabled={typed.trim().toLowerCase() !== email.toLowerCase()}>Delete</button></div>
    <button type="button" className="setup-text-button" onClick={() => { setOpen(false); setTyped(""); }}>Keep my account</button>
    {problem && <p className="ride-save-note" role="alert" data-error="true">{problem}</p>}
  </form>;
}
