import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { api, q } from "../api";
import type { Me } from "../types";
import { Icon } from "../ui";

export function Login() {
  const client = useQueryClient();
  const login = useMutation({
    mutationFn: (body: { username: string; password: string }) => api<Me>("/login", "POST", body),
    onSuccess: (me) => client.setQueryData(q.me.queryKey, me),
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    login.mutate({ username: String(f.get("username")), password: String(f.get("password")) });
  };
  return (
    <div className="login">
      <form onSubmit={submit}>
        <div className="logo"><Icon name="docs" />DocuMind</div>
        <h1>Sign in</h1>
        <p className="muted">Your documents stay on this computer.</p>
        <label>Username<input className="input" name="username" autoComplete="username" autoFocus required /></label>
        <label>Password<input className="input" name="password" type="password" autoComplete="current-password" required /></label>
        {login.error && <p className="bad-text" role="alert">{login.error.message}</p>}
        <button className="btn primary" disabled={login.isPending}>{login.isPending ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
