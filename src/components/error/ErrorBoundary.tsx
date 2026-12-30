import { Component, type ErrorInfo, type ReactNode } from "react";
import type { DeviceController } from "../../lib/device/controller";
import { ErrorScreen } from "./ErrorScreen";

export interface ErrorBoundaryProps {
  controller: DeviceController;
  /** burnwright's version, for the details. */
  version?: string | null;
  children: ReactNode;
}

interface Caught {
  error: unknown;
  /** Where in the window it happened, from React. */
  where: string;
}

interface ErrorBoundaryState {
  caught: Caught | null;
  /** How many times the window has been put back. */
  tries: number;
}

/**
 * Stands in for the window when something in it can't be drawn. Without
 * this React takes everything down and leaves it blank. The buffer and any
 * running operation are in the controller, outside what's drawn, so the
 * window can be put back with nothing lost.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { caught: null, tries: 0 };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { caught: { error, where: "" } };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.setState({ caught: { error, where: info.componentStack ?? "" } });
  }

  private readonly redraw = (): void => {
    // It came back: the panels that are only a view of the buffer are the
    // likeliest to be in the way, and they can be opened again.
    if (this.state.tries > 0) {
      this.props.controller.closeDiff();
      this.props.controller.closeInspect();
    }
    this.setState(({ tries }) => ({ caught: null, tries: tries + 1 }));
  };

  render(): ReactNode {
    const { caught, tries } = this.state;
    if (!caught) return this.props.children;
    return (
      <ErrorScreen
        controller={this.props.controller}
        version={this.props.version ?? null}
        error={caught.error}
        where={caught.where}
        again={tries > 0}
        onRedraw={this.redraw}
      />
    );
  }
}
