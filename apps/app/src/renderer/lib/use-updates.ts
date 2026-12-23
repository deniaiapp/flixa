import { useEffect, useState } from "react";
import type { UpdatesState } from "../../shared/types";
import { api } from "./api";
import { IS_REMOTE } from "./platform";

/** What the main process knows of newer versions, as it changes. Null until it is read. */
export function useUpdates(): UpdatesState | null {
  const [state, setState] = useState<UpdatesState | null>(null);
  useEffect(() => {
    if (IS_REMOTE) {
      return;
    }
    const off = api.onUpdatesChanged(setState);
    api.updatesState().then(
      (read) => setState((current) => current ?? read),
      () => undefined,
    );
    return off;
  }, []);
  return state;
}
