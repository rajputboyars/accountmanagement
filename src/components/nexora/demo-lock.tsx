import { Lock } from "lucide-react";
import { isDemoMode } from "@/server/env";
import { getT } from "@/server/i18n";

/**
 * On the public demo every visitor shares one shop, so settings that define the shop are shown but cannot be
 * changed. The inputs are disabled here for clarity only; the services refuse the change on the server too.
 */
export async function DemoLock({ children, quiet = false }: { children: React.ReactNode; quiet?: boolean }) {
  if (!isDemoMode()) return <>{children}</>;
  if (quiet) return <fieldset disabled className="m-0 min-w-0 border-0 p-0 opacity-70">{children}</fieldset>;
  const t = await getT();
  return (
    <div className="flex flex-col gap-3">
      <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
        <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("demo.readOnly")}</span>
      </p>
      <fieldset disabled className="m-0 min-w-0 border-0 p-0 opacity-70">
        {children}
      </fieldset>
    </div>
  );
}
