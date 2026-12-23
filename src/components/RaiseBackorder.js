// P62 (owner, 23 Dec 2026): put an item that is already on the workorder on backorder, when it turns out it
// isn't in stock. Saved with the page's Save button; the server checks it again.
export default function RaiseBackorder({ item, stock, onChange }) {
  const quantity = Number(item.quantity) || 0;
  const have = item.is_custom ? 0 : Math.max(0, Number(stock) || 0);
  const raised = Number(item.raise_backorder) || 0;
  if (have > 0) {
    return <p className="mt-1 text-xs text-gray-600">{have} more in stock, so no backorder is needed.</p>;
  }
  return (
    <div className="mt-1 text-xs text-gray-700">
      <label className="inline-flex items-center gap-1.5">
        <input type="checkbox" checked={raised > 0} onChange={(e) => onChange(e.target.checked ? quantity : 0)} />
        {item.is_custom ? 'Not here yet: backorder' : 'Not in stock: backorder'}
      </label>
      {raised > 0 && quantity > 1 && (
        <label className="mt-1 flex items-center gap-1.5">
          <input
            type="number" min="1" max={quantity} step="1" aria-label={`How many ${item.product_id} to backorder`}
            className="w-14 rounded border px-1 py-0.5"
            value={raised}
            onChange={(e) => onChange(Math.min(quantity, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
          />
          of {quantity}
        </label>
      )}
      {raised > 0 && <p className="mt-1 text-purple-700">{item.is_custom ? 'Press Save. Mark it as arrived here when it comes in.' : 'Press Save. The next to come in go to this workorder.'}</p>}
    </div>
  );
}
