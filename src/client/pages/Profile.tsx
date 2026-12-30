// The profile: your rider standing over the bike (ProfileStage), and three tabs beside him: your
// rides (history), rider & bike (his kit and paint are picked under him, on the stage), and the account.
// The top rail's history icon opens Rides; the account chip opens Account.
import { Suspense, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Canvas } from "@react-three/fiber";
import { TopBar } from "../ui/TopBar";
import { RideHistory } from "../ui/RideHistory";
import { commitCallsign, RiderSettings } from "../ui/RiderDialog";
import { AccountPanel } from "../ui/AccountDialog";
import { ProfileStage } from "../scene/ProfileStage";
import { AssetBoundary } from "../scene/AssetBoundary";
import { canDraw3d } from "../renderQuality";
import { signOut, useAccount } from "../account";
import { useGame } from "../store";

const TABS = [{ id: "rides", label: "Rides" }, { id: "rider", label: "Rider & bike" }, { id: "account", label: "Account" }] as const;
type Tab = typeof TABS[number]["id"];

/** Wide screens: the panel on the left, the rider to the right. Phones: the rider above the panel. */
function useShift() {
  const pick = () => innerWidth > 980 ? "right" as const : "up" as const;
  const [shift, setShift] = useState(pick);
  useEffect(() => { const on = () => setShift(pick()); addEventListener("resize", on); return () => removeEventListener("resize", on); }, []);
  return shift;
}

export function Profile() {
  const nav = useNavigate(), { search } = useLocation(), params = useParams();
  const tab: Tab = TABS.some(t => t.id === params.tab) ? params.tab as Tab : "rides";
  const account = useAccount(), signedIn = account.status === "signedIn";
  const { myName, myAppearance, myBikeAppearance } = useGame();
  const shift = useShift();
  // The callsign is saved when you leave its field, press Enter, change tab or leave the page.
  const [name, setName] = useState(myName), typed = useRef(name);
  typed.current = name;
  useEffect(() => () => { if (typed.current !== useGame.getState().myName) commitCallsign(typed.current); }, []);
  useEffect(() => { if (name !== myName) commitCallsign(name); }, [tab]);
  // A name from elsewhere (the account, on sign-in) shows, unless you are typing one.
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (document.activeElement !== nameInput.current) setName(myName); }, [myName]);
  // Back from connecting an app (Strava's sign-in returns to the home page, which sends it here).
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    const q = new URLSearchParams(search), connected = q.get("connected"), problem = q.get("connect_error") ?? q.get("signin_error"), signedIn = q.get("signed_in");
    if (!connected && !problem && !signedIn) return;
    setNotice(problem ? { text: problem, error: true } : signedIn ? { text: "Signed in with Google." } : { text: `${connected === "strava" ? "Strava" : connected} is connected: your finished rides on a trainer or power meter go there by themselves.` });
    nav(`/profile/account`, { replace: true });
  }, [search]);
  const level = signedIn && account.progress ? `LV ${account.progress.level} · ${account.progress.xp.toLocaleString()} XP` : null;

  return (
    <div className="profile">
      <div className="profile-stage" aria-hidden="true">
        {/* Without WebGL on a GPU the profile goes on without its 3D rider. */}
        {canDraw3d() && <AssetBoundary name="profile stage" fallback={null}><Canvas shadows dpr={[1, 1.75]} gl={{ antialias: true, powerPreference: "high-performance" }} camera={{ fov: 30, near: .1, far: 60, position: [-2.5, 1.3, 3.3] }}>
          <Suspense fallback={null}>
            <ProfileStage appearance={myAppearance} bikeAppearance={myBikeAppearance} shift={shift} />
          </Suspense>
        </Canvas></AssetBoundary>}
      </div>
      <TopBar />
      <main className="profile-main">
        <section className="setup-dialog profile-panel" aria-label="Your profile">
          <header>
            <div>
              <span className="setup-eyebrow">{level ?? (signedIn ? "Signed in" : "Guest · saved in this browser")}</span>
              {/* Your callsign, edited right here: the profile's heading is the field. */}
              <h2><input ref={nameInput} className="profile-name bare-input" aria-label="Callsign" value={name} maxLength={24} autoComplete="off" spellCheck={false} placeholder="rider" onChange={e => setName(e.target.value)} onBlur={() => commitCallsign(name)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commitCallsign(name); e.currentTarget.blur(); } }} /></h2>
            </div>
          </header>
          <nav className="setup-tabs profile-tabs" role="tablist" aria-label="Profile">
            {TABS.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} aria-pressed={tab === t.id} onClick={() => nav(`/profile/${t.id}`)}>{t.label}</button>)}
          </nav>
          <div className="setup-dialog-body profile-body" role="tabpanel" aria-label={TABS.find(t => t.id === tab)!.label}>
            {tab === "rides" && <RideHistory signedIn={signedIn} signIn={() => nav("/profile/account")} />}
            {tab === "rider" && <RiderSettings name={name} setName={setName} onEnter={() => commitCallsign(name)} nameField={false} />}
            {tab === "account" && <>
              <AccountPanel notice={notice} close={() => {}} />
              {signedIn && <p className="profile-signout"><button type="button" className="setup-text-button" onClick={signOut}>Sign out</button></p>}
            </>}
          </div>
        </section>
      </main>
    </div>
  );
}
