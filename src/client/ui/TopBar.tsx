// The top rail of the home page, All routes and the profile: the logo (home), what the home page
// passes for the middle, the music, your rides and the account (both open the profile).
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAccount } from "../account";
import { useMusic } from "../music/menuMusic";
import { Logo } from "./Logo";

function AccountChip() {
  const account = useAccount();
  if (account.status === "checking") return null;
  const label = account.status === "signedIn" ? account.progress ? `LV ${account.progress.level} · ${account.user!.name.toUpperCase()}` : "ACCOUNT" : account.status === "offline" ? "ACCOUNTS OFFLINE" : "SIGN IN";
  return <Link to="/profile/account" className="op-pill op-account-chip op-mono" data-signed-in={account.status === "signedIn"}><span>{label}</span></Link>;
}

/** The menus' music, on or off. */
function MusicToggle() {
  const { on, toggle } = useMusic();
  return <button type="button" className="op-pill op-history op-music" aria-pressed={on} aria-label={on ? "Music on" : "Music off"} title={on ? "Music on" : "Music off"} onClick={toggle}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />{on ? <><path d="M15.5 9a4 4 0 0 1 0 6" /><path d="M18.3 6.5a7.5 7.5 0 0 1 0 11" /></> : <path d="M16 9.5l5 5M21 9.5l-5 5" />}</svg>
  </button>;
}

export function TopBar({ besideLogo, center }: { besideLogo?: ReactNode; center?: ReactNode }) {
  return (
    <header className="op-top">
      <div className="op-top-left">
        <Link to="/" className="op-brand" aria-label="OpenPack home"><Logo height={18} className="op-logo" /></Link>
        {besideLogo}
      </div>
      <div className="op-top-center">{center}</div>
      <div className="op-top-right">
        <MusicToggle />
        <Link to="/profile/rides" className="op-pill op-history" aria-label="Your rides" title="Your rides">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" /><path d="M3.5 3.5v5h5" /><path d="M12 7.5V12l3 2" /></svg>
        </Link>
        <AccountChip />
      </div>
    </header>
  );
}
