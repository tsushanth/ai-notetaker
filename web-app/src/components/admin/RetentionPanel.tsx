'use client';

// "Coming back" and "Retention features" cards of /admin. Data: GET /api/admin/retention on the backend (admin accounts only).
// A failure here is contained: the rest of the dashboard does not depend on it.
import { useEffect, useState } from 'react';
import { cellTitle, fmtCell, isRetentionResponse, type CohortRow, type FeaturePanel, type RetentionData } from '@/lib/retentionTypes';
import { Dot, Section, ago, num, pct } from './ui';

const ERA_DOT: Record<string, string> = { before_nov24: 'bg-[#6b7280]', nov24_dec1: 'bg-[#f59e0b]', dec2_on: 'bg-[#22c55e]' };
const FEATURE_NAME: Record<string, string> = { follow: 'Follow channels', library: 'Library', queue: 'Save for later', share: 'Share cards', digest: 'Digest', notification: 'Notification budget' };

function CohortTable({ title, rows, labelHead }: { title: string; rows: CohortRow[]; labelHead: string }) {
  return (
    <div className="card !p-4 overflow-x-auto">
      <h3 className="text-sm font-medium">{title}</h3>
      {rows.length === 0 ? <p className="mt-3 text-sm text-[var(--text-muted)]">No installs in this range.</p> : (
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-[var(--text-muted)]"><th className="py-1 pr-3 font-normal">{labelHead}</th><th className="py-1 pr-3 text-right font-normal">Installs</th><th className="py-1 pr-3 text-right font-normal">Day 1</th><th className="py-1 pr-3 text-right font-normal">Day 2</th><th className="py-1 text-right font-normal">Day 7</th></tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="py-1.5 pr-3"><span className={`mr-2 inline-block h-2 w-2 rounded-full ${ERA_DOT[r.era] ?? 'bg-[#6b7280]'}`} aria-hidden />{r.label}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{num(r.installs)}</td>
                {([r.d1, r.d2, r.d7] as const).map((c, i) => (
                  <td key={i} title={cellTitle(c)} className={`py-1.5 text-right tabular-nums ${i < 2 ? 'pr-3' : ''} ${c.rate == null ? 'text-[var(--text-muted)]' : ''}`}>{fmtCell(c)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function FeatureCard({ f }: { f: FeaturePanel }) {
  const empty = f.events === 0;
  const alarming = f.lastHour.ok + f.lastHour.failed >= 10 && f.lastHour.failed / (f.lastHour.ok + f.lastHour.failed) >= 0.2;
  return (
    <div className="card !p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium"><Dot level={empty ? 'off' : alarming ? 'down' : 'ok'} />{FEATURE_NAME[f.feature] ?? f.feature}</h3>
        <span className="text-xs text-[var(--text-muted)]">{empty ? 'no events yet' : `last event ${ago(f.lastEventAt)}`}</span>
      </div>
      {empty ? <p className="mt-3 text-sm text-[var(--text-muted)]">Nothing reported. Expected while the feature flag is off.</p> : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
            <div><p className="text-xs text-[var(--text-muted)]">Events</p><p className="tabular-nums">{num(f.events)}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Success rate</p><p className="tabular-nums">{f.successRate == null ? '-' : pct(f.successRate)}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Failed</p><p className="tabular-nums">{num(f.failed)} of {num(f.outcomes)}</p></div>
          </div>
          <p className="mt-2 text-xs text-[var(--text-muted)]">{f.steps.slice(0, 6).map((s) => `${s.name} ${num(s.count)}`).join(' · ')}</p>
          {f.failuresByReason.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm">
              {f.failuresByReason.slice(0, 5).map((r) => <li key={r.name} className="flex justify-between"><span className="text-[var(--text-secondary)]">{r.name}</span><span className="tabular-nums">{num(r.count)}</span></li>)}
            </ul>
          )}
          {f.deniedByReason && f.deniedByReason.length > 0 && (
            <p className="mt-2 text-xs text-[var(--text-muted)]">Denied: {f.deniedByReason.map((r) => `${r.name} ${num(r.count)}`).join(' · ')}</p>
          )}
        </>
      )}
    </div>
  );
}

export default function RetentionPanel({ token, apiBase }: { token: string; apiBase: string }) {
  const [data, setData] = useState<RetentionData | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`${apiBase}/api/admin/retention`, { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } });
        if (r.status === 404) throw new Error('This account is not on the admin list.');
        const j: unknown = await r.json().catch(() => null);
        if (!r.ok || !isRetentionResponse(j)) throw new Error(`Unexpected response (HTTP ${r.status}).`);
        if (!cancelled) setData(j.data);
      } catch (e: unknown) { if (!cancelled) setErr(e instanceof Error ? e.message : 'failed to load'); }
    })();
    return () => { cancelled = true; };
  }, [apiBase, token]);

  if (err) return <Section title="Coming back (cohorts)"><p className="text-sm text-[var(--accent-red)]" role="alert">Retention data could not be loaded: {err}</p></Section>;
  if (!data) return <Section title="Coming back (cohorts)"><p className="text-sm text-[var(--text-muted)]">Loading...</p></Section>;

  const c = data.cohorts;
  return (
    <>
      <Section title="Coming back (cohorts)" hint={`Installs in the last ${data.days} days`}>
        {data.errors.length > 0 && <p className="mb-3 text-sm text-[var(--accent-red)]" role="alert">{data.errors.join('. ')}.</p>}
        {c && (
          <>
            <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
              {c.eras.map((e) => <span key={e.id} className="flex items-center gap-1.5"><span className={`inline-block h-2 w-2 rounded-full ${ERA_DOT[e.id] ?? 'bg-[#6b7280]'}`} aria-hidden />{e.label}</span>)}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <CohortTable title="By design era (install date)" rows={c.byEra} labelHead="Era" />
              <CohortTable title="By app version" rows={c.byVersion} labelHead="Version at install" />
            </div>
            <div className="mt-3"><CohortTable title="By install week (week starts Monday, UTC)" rows={c.byWeek} labelHead="Week of" /></div>
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              A user is {c.identity}. {c.definition} {c.installs.toLocaleString('en-US')} installs counted.
              {c.truncated ? ' The activity query hit its row limit, so the newest days may be undercounted.' : ''}
            </p>
          </>
        )}
      </Section>

      <Section title="Retention features" hint="rt_ events from the app; empty while the feature flags are off">
        {data.failing.length > 0 && (
          <ul className="mb-3 space-y-2">
            {data.failing.map((f) => (
              <li key={f.feature} className="card !p-3 flex items-start gap-2.5 text-sm" role="alert"><Dot level="down" /><span>{FEATURE_NAME[f.feature] ?? f.feature}: {f.failed} of {f.total} outcomes failed in the last hour ({Math.round(f.rate * 100)}%), most often {f.topReason}</span></li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 md:grid-cols-2">{data.features.map((f) => <FeatureCard key={f.feature} f={f} />)}</div>
        <p className="mt-2 text-xs text-[var(--text-muted)]">An alert goes to the project mailbox when a feature fails 20% or more of at least 10 outcomes within an hour.</p>
      </Section>
    </>
  );
}
