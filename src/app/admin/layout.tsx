"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { adminCheck, adminSessionEmail, adminSignOut } from "@/lib/admin";
import { Notice, Spinner } from "@/components/ui";

/**
 * The provider's admin dashboard: a separate app from the shop's till.
 *
 * Its own sign-in (app/admin/login) and its own session storage, so it never
 * shares — or disturbs — a shop user's sign-in in the same browser. Nothing
 * of the till appears here: no shop menu, no sync, no offline copy. Every
 * visit re-asks the database whether this account is still an admin, and the
 * database refuses every admin function to anyone who is not.
 */
export default function AdminLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isLogin = pathname === "/admin/login";
  const [state, setState] = useState<"checking" | "admin" | "offline">("checking");
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    if (isLogin) return;
    let alive = true;
    (async () => {
      const result = await adminCheck();
      if (!alive) return;
      if (result === "admin") {
        setEmail(await adminSessionEmail());
        setState("admin");
      } else if (result === "offline") {
        setState("offline");
      } else {
        if (result === "not_admin") await adminSignOut();
        router.replace("/admin/login");
      }
    })();
    return () => {
      alive = false;
    };
  }, [isLogin, pathname, router]);

  if (isLogin) return <div className="min-h-dvh bg-canvas">{children}</div>;

  return (
    <div className="min-h-dvh bg-canvas">
      <AdminTopBar email={email} />
      {state === "checking" && (
        <div className="flex justify-center p-10 text-muted">
          <Spinner />
        </div>
      )}
      {state === "offline" && (
        <div className="mx-auto max-w-xl p-4">
          <Notice tone="warn">The admin needs the internet. Connect and reload.</Notice>
        </div>
      )}
      {state === "admin" && children}
    </div>
  );
}

function AdminTopBar({ email }: { email: string | null }) {
  const router = useRouter();
  return (
    <header className="no-print sticky top-0 z-10 bg-frame text-on-frame shadow-sm">
      <div className="mx-auto flex min-h-14 w-full max-w-7xl items-center justify-between gap-3 px-4 lg:px-6">
        <Link href="/admin" className="flex min-h-12 items-center gap-2 font-bold">
          <span
            aria-hidden
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-frame-gold text-sm font-black text-frame"
          >
            D
          </span>
          <span>
            Duka Lite <span className="font-semibold text-frame-gold">Admin</span>
          </span>
        </Link>
        <span className="flex min-w-0 items-center gap-2">
          {email && <span className="hidden truncate text-sm text-on-frame-muted sm:inline">{email}</span>}
          <button
            type="button"
            onClick={async () => {
              await adminSignOut();
              router.replace("/admin/login");
            }}
            className="flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-on-frame-muted transition-colors hover:bg-frame-raised hover:text-on-frame"
          >
            Sign out
          </button>
        </span>
      </div>
    </header>
  );
}
