"use client";

import * as React from "react";
import Link from "next/link";
import { FolderTree, ListChecks } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Panel, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Switch } from "@/components/ui/switch";
import { ROLE_GROUPS, type GlAccount, type PostingSetup } from "@/lib/api/schemas/gl";
import { businessToday } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";
import {
  useFillDefaultRules,
  useGlAccounts,
  usePostingSetup,
  useSavePostingSettings,
  useSetPostingRule,
} from "@/lib/query/gl";
import { accountName, errorOf, Field, FormAlert, type FormError } from "./parts";

type Rule = PostingSetup["rules"][number];

const missingOf = (setup: PostingSetup) => setup.rules.filter((rule) => rule.account_id === null).length;

function SettingsPanel({ setup }: { setup: PostingSetup }) {
  const { t } = useI18n();
  const save = useSavePostingSettings();
  const [enabled, setEnabled] = React.useState(setup.enabled);
  const [start, setStart] = React.useState(() => setup.start_date ?? businessToday());
  const [startError, setStartError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const [touched, setTouched] = React.useState(false);
  // The date can be saved on its own: opening balances need it before posting is turned on.
  const changed = enabled !== setup.enabled || (setup.start_date === null ? touched : start !== setup.start_date);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!start) {
      setStartError(t("posting.errStartRequired"));
      return;
    }
    save.mutateAsync({ enabled, start_date: start }).then(
      () => toast.success(t(enabled ? "posting.settingsSavedOn" : "posting.settingsSavedOff")),
      (error) => setFormError(errorOf(t, error)),
    );
  };

  return (
    <Panel aria-label={t("posting.settingsTitle")}>
      <PanelHead title={t("posting.settingsTitle")} />
      <form onSubmit={submit} className="flex flex-col gap-4 p-[18px]" noValidate>
        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          label={t("posting.switchLabel")}
          description={t("posting.switchHint")}
        />
        <div className="max-w-[320px]">
          <Field
            id="posting-start"
            label={t("posting.startDate")}
            hint={t(
              setup.start_date_lock === "DOCUMENTS"
                ? "posting.startDateLocked"
                : setup.start_date_lock === "OPENING_BALANCES"
                  ? "posting.startDateLockedOpening"
                  : "posting.startDateHint",
            )}
            error={startError}
          >
            <DateInput
              id="posting-start"
              value={start}
              disabled={setup.start_date_lock !== null}
              onChange={(iso) => {
                setStart(iso);
                setTouched(true);
                setStartError("");
              }}
              invalid={!!startError}
              describedBy="posting-start-note"
            />
          </Field>
        </div>
        <FormAlert error={formError} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" disabled={!changed || save.isPending}>
            {save.isPending ? t("gl.saving") : t("gl.save")}
          </Button>
          {setup.enabled ? (
            <Button asChild variant="ghost">
              <Link href="/journal">{t("posting.goToJournal")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
    </Panel>
  );
}

function RuleRow({ rule, accounts }: { rule: Rule; accounts: GlAccount[] }) {
  const { t, locale } = useI18n();
  const setRule = useSetPostingRule();
  const id = `rule-${rule.role}`;
  const name = t(`posting.role_${rule.role}`);
  const usable = accounts.filter((a) => a.is_active && !a.is_group && rule.account_types.includes(a.account_type));

  const pick = (value: string) => {
    const account = accounts.find((a) => String(a.id) === value);
    if (!account || account.id === rule.account_id) return;
    setRule.mutateAsync({ role: rule.role, account_id: account.id }).then(
      () => toast.success(t("posting.ruleSaved", { name, account: `${account.code} ${accountName(account, locale)}` })),
      (error) => toast.error(errorOf(t, error).message),
    );
  };

  return (
    <li className="grid items-center gap-x-6 gap-y-2 border-b border-[var(--border)] px-[18px] py-3 last:border-b-0 md:grid-cols-2">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13px] font-medium">
          {name}
        </label>
        <p id={`${id}-note`} className="text-[12px] text-[var(--muted)]">
          {t(`posting.hint_${rule.role}`)}
        </p>
      </div>
      <Select
        id={id}
        value={rule.account_id === null ? "" : String(rule.account_id)}
        onChange={pick}
        disabled={setRule.isPending}
        invalid={rule.account_id === null}
        describedBy={`${id}-note`}
        placeholder={t("posting.chooseAccount")}
        options={usable.map((a) => ({ value: String(a.id), code: a.code, label: accountName(a, locale) }))}
      />
    </li>
  );
}

/** GL1: turn automatic posting on or off, and choose the account each part of an entry goes to. */
export function PostingRules({ onGoToChart }: { onGoToChart: () => void }) {
  const { t } = useI18n();
  const setup = usePostingSetup();
  const chart = useGlAccounts();
  const fill = useFillDefaultRules();

  if (setup.isLoading || chart.isLoading) return <LoadingState />;
  if (!setup.data || !chart.data) {
    return (
      <ErrorState
        error={setup.error ?? chart.error}
        onRetry={() => {
          void setup.refetch();
          void chart.refetch();
        }}
      />
    );
  }
  if (chart.data.length === 0) {
    return (
      <EmptyState
        title={t("posting.noChartTitle")}
        message={t("posting.noChartBody")}
        action={
          <Button variant="primary" onClick={onGoToChart}>
            <FolderTree aria-hidden className="h-4 w-4" />
            {t("posting.goToChart")}
          </Button>
        }
      />
    );
  }

  const missing = missingOf(setup.data);
  const fillDefaults = () => {
    fill.mutateAsync().then(
      (next) => {
        const n = missing - missingOf(next);
        if (n > 0) toast.success(t("posting.filled", { n }));
        else toast.error(t("posting.fillNone"));
      },
      (error) => toast.error(errorOf(t, error).message),
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {missing > 0 ? (
        <Banner
          tone="warning"
          title={t("posting.rulesMissing", { n: missing })}
          actions={
            <Button size="sm" variant="primary" disabled={fill.isPending} onClick={fillDefaults}>
              <ListChecks aria-hidden className="h-4 w-4" />
              {fill.isPending ? t("gl.saving") : t("posting.fillDefaults")}
            </Button>
          }
        >
          {t("posting.rulesMissingBody")}
        </Banner>
      ) : null}
      {/* keyed: the form starts again from what was saved */}
      <SettingsPanel key={`${setup.data.enabled}-${setup.data.start_date}-${setup.data.start_date_lock}`} setup={setup.data} />
      <p className="max-w-[80ch] text-[12.5px] text-[var(--muted)]">{t("posting.rulesIntro")}</p>
      {ROLE_GROUPS.map((group) => (
        <Panel key={group} aria-label={t(`posting.group${group}`)}>
          <PanelHead title={t(`posting.group${group}`)} />
          <ul>
            {setup.data!.rules
              .filter((rule) => rule.group === group)
              .map((rule) => (
                <RuleRow key={rule.role} rule={rule} accounts={chart.data!} />
              ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
}
