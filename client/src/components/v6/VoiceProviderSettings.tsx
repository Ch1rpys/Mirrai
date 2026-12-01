import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * The account-level MiniMax credential (B7.7).
 *
 * Only the cloud route needs it, and only the user's own key is ever
 * used: the server stores it wrapped, never returns the plaintext, and
 * never sends the reference recording unless the user presses the
 * convenient-clone button on a persona. The card says all of that in one
 * line because it is the kind of thing that must not surprise anyone.
 */
export default function VoiceProviderSettings() {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const status = trpc.voiceClone.provider.get.useQuery();
  const save = trpc.voiceClone.provider.save.useMutation({
    onSuccess: () => {
      toast.success(t("voiceClone.provider.saved"));
      void utils.voiceClone.provider.get.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const test = trpc.voiceClone.provider.test.useMutation({
    onSuccess: (result) => toast.success(t("voiceClone.provider.testOk", { count: result.voiceCount })),
    onError: (error) => toast.error(error.message),
  });
  const remove = trpc.voiceClone.provider.delete.useMutation({
    onSuccess: () => {
      toast.success(t("voiceClone.provider.deleted"));
      void utils.voiceClone.provider.get.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const configured = status.data?.configured === true;
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");

  return (
    <div className="rounded-xl border border-border/70 bg-muted/30 p-4 space-y-3">
      <div>
        <p className="text-sm font-medium">{t("voiceClone.provider.title")}</p>
        <p className="text-xs text-muted-foreground leading-relaxed mt-1">
          {t("voiceClone.provider.desc")}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="voice-provider-key" className="text-xs text-muted-foreground">
          {t("voiceClone.provider.key")}
        </Label>
        <Input
          id="voice-provider-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          placeholder={configured ? t("voiceClone.provider.configured") : "sk-…"}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="voice-provider-base" className="text-xs text-muted-foreground">
          {t("voiceClone.provider.baseUrl")}
        </Label>
        <Input
          id="voice-provider-base"
          value={baseUrl}
          placeholder={status.data?.baseUrl ?? "api.minimaxi.com/v1"}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={save.isPending || !apiKey.trim()}
          onClick={() =>
            save.mutate({
              apiKey: apiKey.trim(),
              ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
            })
          }
        >
          {t("voiceClone.provider.save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={test.isPending || !configured}
          onClick={() => test.mutate()}
        >
          {t("voiceClone.provider.test")}
        </Button>
        {configured && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            {t("voiceClone.provider.delete")}
          </Button>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        {t("voiceClone.provider.costNote")}
      </p>
    </div>
  );
}
