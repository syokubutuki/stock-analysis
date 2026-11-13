import { evidenceDetails, type AnalysisEvidence } from "../../lib/analysis-evidence";

export default function EvidenceSummary({ evidence }: { evidence: AnalysisEvidence }) {
  return (
    <aside aria-label="この結果の根拠" className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-6 text-slate-700">
      <h3 className="font-semibold text-slate-900">この結果の根拠</h3>
      <p>{evidence.statement}</p>
      <dl className="mt-2 space-y-1">
        {evidenceDetails(evidence).map(({ label, value }) => (
          <div key={label} className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{label}:</dt><dd className="min-w-0 break-all">{value}</dd>
          </div>
        ))}
      </dl>
      {evidence.recordLink && <p className="mt-2"><a className="text-blue-700 underline" href={evidence.recordLink.href}>{evidence.recordLink.label}</a></p>}
      {evidence.limitations.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4">{evidence.limitations.map((limit) => <li key={limit}>{limit}</li>)}</ul>}
    </aside>
  );
}
