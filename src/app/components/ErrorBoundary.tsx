import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Top-level crash guard (E2E audit N1) — a render throw anywhere in the tree
 * (malformed projection data, a bad WS frame) used to unmount the whole app
 * mid-demo with no recovery but a manual reload. This catches it and offers
 * that reload as an explicit action instead of a blank page. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Ledgerline crashed:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-ink px-6 text-center">
        <p className="text-lg font-medium text-text-primary">Something went wrong.</p>
        <p className="mono max-w-md text-sm text-text-secondary">{error.message}</p>
        <button className="btn btn--primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
