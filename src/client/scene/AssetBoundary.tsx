// A texture or HDRI that fails to download must not take the ride down with it:
// render the fallback (untextured road, no image-based light) and keep going.
import { Component, type ReactNode } from "react";
import { reportError } from "../errorReport";

export class AssetBoundary extends Component<{ fallback: ReactNode; children: ReactNode; name: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.warn(`[assets] ${this.props.name} unavailable:`, error instanceof Error ? error.message : error); reportError(error, `asset ${this.props.name}`.slice(0, 40)); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
