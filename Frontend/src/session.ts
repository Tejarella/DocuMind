import { api, SIGNED_OUT } from "./api";
import { useAction } from "./overlays";

export const useSignOut = () => useAction(() => api("/logout", "POST"), () => window.dispatchEvent(new Event(SIGNED_OUT)));
