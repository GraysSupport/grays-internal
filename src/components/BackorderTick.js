import { shortfall } from '../utils/backorder';

// P62 (owner, 23 Dec 2026): shown under a new workorder line whose product doesn't have enough stock.
export default function BackorderTick({ row, product, summary, onChange, className = '' }) {
  if (!summary?.ready) return null;
  if (row.is_custom) {
    // P63: an Other item has no stock, so it is always offered, and someone marks it as arrived later.
    return (
      <div className={`text-sm ${row.backordered === true ? 'rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-800' : 'text-gray-700'} ${className}`}>
        <label className="inline-flex items-start gap-2 font-medium">
          <input type="checkbox" className="mt-0.5" checked={row.backordered === true} onChange={(e) => onChange(e.target.checked)} />
          <span>Backorder: not here yet</span>
        </label>
        {row.backordered === true && <p className="mt-0.5">Other items aren’t tracked in stock. When it comes in, mark it as arrived on the workorder.</p>}
      </div>
    );
  }
  if (!product) return null;
  const quantity = Number(row.quantity) || 0;
  const short = shortfall(product, quantity);
  if (short <= 0) return null;
  const have = quantity - short;
  const ahead = Number(summary.waiting?.[product.sku]) || 0;
  return (
    <div className={`rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 ${className}`}>
      <label className="inline-flex items-start gap-2 font-medium">
        <input type="checkbox" className="mt-0.5" checked={row.backordered === true} onChange={(e) => onChange(e.target.checked)} />
        <span>Backorder {short} × {product.sku}</span>
      </label>
      <p className="mt-0.5">
        {have > 0 ? `Only ${have} in stock — ${have === 1 ? 'it is' : 'they are'} taken now.` : 'Not in stock.'}{' '}
        {short === 1 ? 'The next one' : `The next ${short}`} to come in {short === 1 ? 'goes' : 'go'} to this workorder
        {ahead > 0 ? `, after ${ahead} already on backorder.` : '.'}
      </p>
    </div>
  );
}
