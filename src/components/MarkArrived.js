// P63 (owner, 23 Dec 2026): an "Other" item on backorder has no stock to watch, so someone says when it came in.
// Saved with the page's Save button.
export default function MarkArrived({ item, onChange }) {
  const owed = Number(item.backorder_qty) || 0;
  const arrived = Number(item.arrived) || 0;
  return (
    <div className="mt-1 text-xs text-gray-700">
      <label className="inline-flex items-center gap-1.5">
        <input type="checkbox" checked={arrived > 0} onChange={(e) => onChange(e.target.checked ? owed : 0)} />
        Mark as arrived
      </label>
      {arrived > 0 && owed > 1 && (
        <label className="mt-1 flex items-center gap-1.5">
          <input
            type="number" min="1" max={owed} step="1" aria-label={`How many ${item.product_name} arrived`}
            className="w-14 rounded border px-1 py-0.5"
            value={arrived}
            onChange={(e) => onChange(Math.min(owed, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
          />
          of {owed}
        </label>
      )}
      {arrived > 0 && <p className="mt-1 text-purple-700">Press Save to take {arrived === owed ? 'it' : 'these'} off backorder.</p>}
    </div>
  );
}
