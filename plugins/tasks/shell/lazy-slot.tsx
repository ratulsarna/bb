import { useEffect, useState, type ComponentType } from "react";

type LoadState<P> =
  | { status: "loading"; attempt: number }
  | { status: "ready"; attempt: number; View: ComponentType<P> }
  | { status: "error"; attempt: number };

export function createLazySlot<P extends object>(
  load: () => Promise<ComponentType<P>>,
): ComponentType<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;

  const loadOnce = (): Promise<ComponentType<P>> => {
    if (loaded !== null) return Promise.resolve(loaded);
    pending ??= load()
      .then((View) => {
        loaded = View;
        return View;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      });
    return pending;
  };

  return function LazySlot(props: P) {
    const [state, setState] = useState<LoadState<P>>(() =>
      loaded !== null
        ? { status: "ready", attempt: 0, View: loaded }
        : { status: "loading", attempt: 0 },
    );

    useEffect(() => {
      if (state.status !== "loading") return;
      let active = true;
      void loadOnce().then(
        (View) => {
          if (active)
            setState({ status: "ready", attempt: state.attempt, View });
        },
        () => {
          if (active) {
            setState({ status: "error", attempt: state.attempt });
          }
        },
      );
      return () => {
        active = false;
      };
    }, [state.status, state.attempt]);

    if (state.status === "ready") {
      const View = state.View;
      return <View {...props} />;
    }

    if (state.status === "error") {
      return (
        <p role="alert" className="p-3 text-sm text-destructive">
          Could not load.{" "}
          <button
            type="button"
            className="underline"
            onClick={() =>
              setState({ status: "loading", attempt: state.attempt + 1 })
            }
          >
            Try again
          </button>
        </p>
      );
    }

    return null;
  };
}
