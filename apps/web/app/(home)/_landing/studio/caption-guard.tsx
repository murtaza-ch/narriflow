"use client";

import { Component, type ReactNode } from "react";

type Props = { children: ReactNode; fallback?: ReactNode; resetKey?: string };
type State = { failed: boolean; key: string | undefined };

/**
 * Keeps one caption's painter failure inside its slot: a preset that throws
 * shows `fallback` (default nothing) instead of taking the page down through
 * the global error boundary. Tries again when `resetKey` (the preset) changes.
 */
export class CaptionGuard extends Component<Props, State> {
  override state: State = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    console.warn(JSON.stringify({ level: "warn", message: "landing_caption_failed", presetId: this.props.resetKey, error: String(error) }));
  }

  override render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
