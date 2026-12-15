import { useEffect, useMemo, useState, useCallback } from 'react';
import toast from 'react-hot-toast';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import CreateProductModal from '../../components/CreateProductModal';
import ProductLotsModal from '../../components/ProductLotsModal';
import { getRoles, hasAnyRole } from '../../utils/auth';
import { LOT_TRACKER_ROLES } from '../../utils/lotTracker';
import FreeWeightsTab from '../../components/FreeWeightsTab';
import BrandNewTab from '../../components/BrandNewTab'; // P35
import WebsiteDriftReport from '../../components/WebsiteDriftReport';
import WebsiteGoLiveChecklist from '../../components/WebsiteGoLiveChecklist'; // P27
import { currentUserIsWorkshop } from '../../utils/workshopAccess';
import { websiteStockCell } from '../../utils/websiteStockColumn';
import useTabKeyboard from '../../hooks/useTabKeyboard';
import { CONDITION_OPTIONS, conditionLabel, matchesConditionFilter } from '../../utils/productCondition'; // P34
import { DELIVERY_CATEGORY_OPTIONS, deliveryCategoryLabel, isDeliveryCategory, matchesDeliveryCategoryFilter } from '../../utils/deliveryCategory'; // P42

// G21 (owner, 29 Oct 2026): two tabs — the existing stock list, and the separate Brand New
// Free Weights stock. The tab lives in the URL (?tab=free-weights) so it can be linked.
// G25c (18 Nov 2026): a third tab, "Website drift", for superadmins only.
const TABS = [
  { key: 'current', label: 'Current stock' },
  { key: 'free-weights', label: 'Brand New Free Weights' },
  { key: 'brand-new', label: 'Brand New' }, // P35: condition New + supplier stock (separate from ours)
  { key: 'website-drift', label: 'Website drift', superadminOnly: true },
];
const TAB_KEYS = TABS.map((t) => t.key);

const TONE_CLASS = { ok: 'text-gray-900', warn: 'font-semibold text-amber-800', muted: 'text-gray-700' };

function ProductTabs({ active, onSelect, tabs = TABS }) {
  // P13: arrow keys / Home / End across the visible tabs only (Website drift is skipped when it
  // is not shown). Manual activation: each tab loads its own list and is pushed to the URL.
  const { getTabProps } = useTabKeyboard({ keys: tabs.map((t) => t.key), selected: active, onSelect, idPrefix: 'products' });
  return (
    // Centred (owner, 30 Oct 2026): left-aligned tabs sat under the fixed Home / Back buttons.
    <div role="tablist" aria-label="Products" className="mb-4 flex justify-center gap-1 border-b border-gray-300">
      {tabs.map((t) => (
        <button
          key={t.key}
          {...getTabProps(t.key)}
          className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B50B1D] ${active === t.key ? 'border-[#B50B1D] text-gray-900' : 'border-transparent text-gray-700 hover:text-gray-900'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export default function ProductsPage() {
  const storedUser = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('user') || 'null'); }
    catch { return null; }
  }, []);
  const isSuperadmin = String(storedUser?.access || '').toLowerCase() === 'superadmin';
  // Drift tab: superadmin by role (the server decides; this only hides the tab).
  const canSeeDrift = hasAnyRole(getRoles(), ['superadmin']);
  const visibleTabs = TABS.filter((t) => !t.superadminOnly || canSeeDrift);
  const [products, setProducts] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab = TAB_KEYS.includes(tabParam) && visibleTabs.some((t) => t.key === tabParam) ? tabParam : 'current';
  // Only `tab` changes — anything else in the URL (e.g. ?inStock=) is kept.
  const selectTab = (key) => setSearchParams((prev) => {
    const next = new URLSearchParams(prev);
    if (key === 'current') next.delete('tab');
    else next.set('tab', key);
    return next;
  });
  const [showModal, setShowModal] = useState(false);
  // "View Lots" (in-stock lot numbers per product) — same roles as the Lot Tracker; the server decides.
  const canViewLots = hasAnyRole(getRoles(), LOT_TRACKER_ROLES);
  const [lotsProduct, setLotsProduct] = useState(null);
  const PRODUCTS_PER_PAGE = 20;
  // G25c "Website stock" column: read from the website ONCE per page load (batched server-side,
  // ≤100 SKUs per call), never per row. Shown only when the server allows it (superadmin incl.
  // GS, plus GM); workshop logins never ask (G17).
  const [website, setWebsite] = useState(null); // null = hidden; { items, source, ... }
  const [websiteNote, setWebsiteNote] = useState('');

  const inStockParam = searchParams.get('inStock');
  const inStockFilter = inStockParam === 'true' ? true : inStockParam === 'false' ? false : null;
  // P34: Condition filter, kept in the URL (?condition=CS / ?condition=missing) like ?inStock=.
  const conditionParam = searchParams.get('condition') || '';
  const conditionFilter = conditionParam === 'missing' || CONDITION_OPTIONS.some((o) => o.value === conditionParam) ? conditionParam : '';
  const setConditionFilter = (value) => {
    setCurrentPage(1);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set('condition', value);
      else next.delete('condition');
      return next;
    });
  };
  // P42: Delivery category filter, kept in the URL (?deliveryCategory=benches / =missing).
  const categoryParam = searchParams.get('deliveryCategory') || '';
  const categoryFilter = categoryParam === 'missing' || isDeliveryCategory(categoryParam) ? categoryParam : '';
  const setCategoryFilter = (value) => {
    setCurrentPage(1);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set('deliveryCategory', value);
      else next.delete('deliveryCategory');
      return next;
    });
  };

  const navigate = useNavigate();

  const fetchProducts = useCallback(async () => {
    toast.loading('Loading products...', { id: 'product-load' });
    try {
      // SEC1: the server decides who sees cost from the signed login (added by utils/apiAuth.js).
      const res = await fetch('/api/products');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load');
      setProducts(data);
      toast.success('Products loaded!', { id: 'product-load' });
    } catch (err) {
      toast.error(err.message, { id: 'product-load' });
    }
  }, []);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }
    if (tab === 'current') fetchProducts();
  }, [navigate, fetchProducts, tab]);

  useEffect(() => {
    if (tab !== 'current' || currentUserIsWorkshop()) return undefined;
    let gone = false;
    (async () => {
      try {
        const res = await fetch('/api/website-stock?resource=column');
        if (!res.ok) return; // not allowed for this login → no column
        const data = await res.json();
        if (gone) return;
        if (data.available === false) { setWebsiteNote(data.reason || 'The website connection is not set up here'); return; }
        setWebsite(data);
        if (Array.isArray(data.errors) && data.errors.length) setWebsiteNote(`Part of the website couldn't be read: ${data.errors[0]}`);
      } catch {
        /* the column is extra information — the page works without it */
      }
    })();
    return () => { gone = true; };
  }, [tab]);
  const showWebsite = Boolean(website?.items);
  // P34: the column appears once the server sends condition (database update 0020 applied).
  const showCondition = products.some((p) => p && Object.prototype.hasOwnProperty.call(p, 'condition'));
  // P42: likewise once the server sends delivery_category (database update 0021 applied).
  const showCategory = products.some((p) => p && Object.prototype.hasOwnProperty.call(p, 'delivery_category'));
  const colCount = 6 + (isSuperadmin ? 1 : 0) + (showWebsite ? 1 : 0) + (showCondition ? 1 : 0) + (showCategory ? 1 : 0);

  const filteredProducts = products.filter((product) => {
    const productText = `${product.sku} ${product.name} ${product.brand}`.toLowerCase();
    const keywords = searchTerm.toLowerCase().split(' ').filter(Boolean);
    if (!keywords.every((keyword) => productText.includes(keyword))) return false;

    if (inStockFilter !== null) {
      if (inStockFilter && product.stock <= 0) return false;
      if (!inStockFilter && product.stock > 0) return false;
    }

    // Review I1: a filter left in the URL is ignored while the control is hidden (before 0020).
    if (showCondition && !matchesConditionFilter(product, conditionFilter)) return false;
    if (showCategory && !matchesDeliveryCategoryFilter(product, categoryFilter)) return false;

    return true;
  });

  const totalPages = Math.ceil(filteredProducts.length / PRODUCTS_PER_PAGE);
  const currentProducts = filteredProducts.slice(
    (currentPage - 1) * PRODUCTS_PER_PAGE,
    currentPage * PRODUCTS_PER_PAGE
  );

  const goToPage = (page) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };

  const escapeCsv = (val) => {
    if (val === null || val === undefined) return '""';
    const s = String(val).replace(/"/g, '""');
    return `"${s}"`; // always-quote for safety
  };

  const exportToCsv = () => {
    // Use the filtered (but unpaginated) list
    const rows = filteredProducts;

    if (!rows.length) {
      toast.error('No products to export.');
      return;
    }

    const headers = isSuperadmin
      ? ['SKU', 'Name', 'Brand', 'Stock', 'Price', 'Cost']
      : ['SKU', 'Name', 'Brand', 'Stock', 'Price'];
    if (showCondition) headers.push('Condition');
    if (showCategory) headers.push('Delivery category');
    // P17: the on-screen "Website stock" column, for exactly the viewers who see it (the server decides —
    // superadmin + GM). Added last so existing CSV column positions never shift. Same text as the cell.
    if (showWebsite) headers.push('Website stock');
    const lines = [headers.map(escapeCsv).join(',')];

    for (const p of rows) {
      const line = [
        escapeCsv(p.sku),
        escapeCsv(p.name),
        escapeCsv(p.brand),
        escapeCsv(p.stock ?? ''),
        escapeCsv(Number.isFinite(Number(p.price)) ? Number(p.price).toFixed(2) : (p.price ?? '')),
      ];

      if (isSuperadmin) {
        line.push(
          escapeCsv(Number.isFinite(Number(p.avg_cost)) ? Number(p.avg_cost).toFixed(2) : (p.avg_cost ?? ''))
        );
      }
      if (showCondition) line.push(escapeCsv(p.condition ?? ''));
      if (showCategory) line.push(escapeCsv(p.delivery_category ?? ''));
      if (showWebsite) line.push(escapeCsv(websiteStockCell(website.items[p.sku]).text));

      lines.push(line.join(','));
    }

    const csv = lines.join('\r\n');
    const bom = '\uFEFF'; // helps Excel open UTF-8 correctly
    const blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `products_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success('CSV downloaded.');
  };

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {showModal && (
        <CreateProductModal
          isOpen={showModal}
          onClose={() => setShowModal(false)}
          onCreated={fetchProducts}
        />
      )}
      {lotsProduct && (
        <ProductLotsModal product={lotsProduct} onClose={() => setLotsProduct(null)} />
      )}

      {/* max-sm:pt-16 clears the fixed Home/Back overlay above (F19 incr 2d). */}
      <div className="min-h-screen bg-gray-100 p-6 max-sm:pt-16">
        <ProductTabs active={tab} onSelect={selectTab} tabs={visibleTabs} />
        {tab === 'website-drift' ? (
          <div role="tabpanel" id="products-panel-website-drift" aria-labelledby="products-tab-website-drift">
            <h2 className="mb-4 text-center text-xl font-bold">Website drift</h2>
            <WebsiteGoLiveChecklist />
            <WebsiteDriftReport />
          </div>
        ) : tab === 'brand-new' ? (
          <div role="tabpanel" id="products-panel-brand-new" aria-labelledby="products-tab-brand-new">
            <h2 className="mb-4 text-center text-xl font-bold">Brand New (supplier) stock</h2>
            <BrandNewTab />
          </div>
        ) : tab === 'free-weights' ? (
          <div role="tabpanel" id="products-panel-free-weights" aria-labelledby="products-tab-free-weights">
            <h2 className="mb-4 text-center text-xl font-bold">Brand New Free Weights</h2>
            <FreeWeightsTab />
          </div>
        ) : (
        <div role="tabpanel" id="products-panel-current" aria-labelledby="products-tab-current">
        <div className="flex items-center justify-between mb-4">
          <div className="flex-1 text-center">
            <h2 className="text-xl font-bold">Products</h2>
          </div>
          <div className="flex-shrink-0 flex gap-2">
            <button
              onClick={exportToCsv}
              disabled={filteredProducts.length === 0}
              className="bg-gray-200 text-gray-900 px-4 py-2 rounded hover:bg-gray-300 disabled:opacity-50"
            >
              Export CSV
            </button>
            <button
              onClick={() => setShowModal(true)}
              className="bg-[#B50B1D] text-white px-4 py-2 rounded hover:bg-[#8f0917]"
            >
              + Add Product
            </button>
          </div>
        </div>

        <input
          type="text"
          placeholder="Search by SKU, name, or brand"
          className="mb-4 p-2 border rounded w-full"
          value={searchTerm}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            setCurrentPage(1);
          }}
        />

        {showCondition && (
          <div className="mb-4 flex items-center gap-2 text-sm">
            <label htmlFor="products-condition-filter" className="font-semibold text-gray-900">Condition</label>
            <select
              id="products-condition-filter"
              aria-label="Condition filter"
              className="rounded border p-2"
              value={conditionFilter}
              onChange={(e) => setConditionFilter(e.target.value)}
            >
              <option value="">All conditions</option>
              {CONDITION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.value} — {o.label}</option>
              ))}
              <option value="missing">Condition missing</option>
            </select>
          </div>
        )}

        {showCategory && (
          <div className="mb-4 flex items-center gap-2 text-sm">
            <label htmlFor="products-delivery-category-filter" className="font-semibold text-gray-900">Delivery category</label>
            <select
              id="products-delivery-category-filter"
              aria-label="Delivery category filter"
              className="rounded border p-2"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="">All delivery categories</option>
              {DELIVERY_CATEGORY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
              <option value="missing">Delivery category missing</option>
            </select>
          </div>
        )}

        {(websiteNote || website?.source === 'mock') && (
          <p className="mb-2 text-sm text-gray-700">
            {website?.source === 'mock' && 'Website stock shows sample website data (this Preview has no website connection). '}
            {websiteNote}
          </p>
        )}

        <div className="overflow-x-auto">
        <table className="w-full border text-sm">
          <thead className="bg-gray-100">
            <tr>
              <th className="border px-4 py-2">SKU</th>
              <th className="border px-4 py-2">Name</th>
              <th className="border px-4 py-2">Brand</th>
              {showCondition && <th className="border px-4 py-2">Condition</th>}
              {showCategory && <th className="border px-4 py-2">Delivery category</th>}
              <th className="border px-4 py-2">Stock</th>
              {showWebsite && <th className="border px-4 py-2">Website stock</th>}
              <th className="border px-4 py-2">Price</th>
              {isSuperadmin && <th className="border px-4 py-2">Cost</th>}
              <th className="border px-4 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {currentProducts.map((p) => (
              <tr key={p.sku}>
                <td className="border px-4 py-2">{p.sku}</td>
                <td className="border px-4 py-2">{p.name}</td>
                <td className="border px-4 py-2">{p.brand}</td>
                {showCondition && (
                  <td className="border px-4 py-2">
                    {p.condition ? <span title={conditionLabel(p.condition)}>{p.condition}</span> : <span className="text-gray-700">—</span>}
                  </td>
                )}
                {showCategory && (
                  <td className="border px-4 py-2">
                    {p.delivery_category ? deliveryCategoryLabel(p.delivery_category) : <span className="text-gray-700">—</span>}
                  </td>
                )}
                <td className="border px-4 py-2">{p.stock}</td>
                {showWebsite && (() => {
                  const cell = websiteStockCell(website.items[p.sku]);
                  return <td className={`border px-4 py-2 ${TONE_CLASS[cell.tone]}`}>{cell.text}</td>;
                })()}
                <td className="border px-4 py-2">${p.price}</td>
                {isSuperadmin && (
                  <td className="border px-4 py-2">
                    {p.avg_cost == null ? '—' : `$${Number(p.avg_cost).toFixed(2)}`}
                  </td>
                )}
                <td className="border px-4 py-2 text-center align-middle whitespace-nowrap">
                  <Link className="text-blue-600 underline" to={`/products/${encodeURIComponent(p.sku)}/edit`}>Edit</Link>
                  {canViewLots && (
                    <button
                      type="button"
                      onClick={() => setLotsProduct(p)}
                      aria-label={`View Lots for ${p.sku}`}
                      className="ml-3 text-blue-600 underline"
                    >
                      View Lots
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {currentProducts.length === 0 && (
              <tr>
                <td colSpan={colCount} className="text-center p-4 text-gray-500">
                  No products found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>

        <div className="mt-4 flex justify-between items-center">
          <button
            onClick={() => goToPage(currentPage - 1)}
            disabled={currentPage === 1}
            className="px-3 py-1 border rounded disabled:opacity-50"
          >
            Previous
          </button>

          <div className="text-sm text-gray-600">
            Page {currentPage} of {totalPages}
          </div>

          <button
            onClick={() => goToPage(currentPage + 1)}
            disabled={currentPage === totalPages || totalPages === 0}
            className="px-3 py-1 border rounded disabled:opacity-50"
          >
            Next
          </button>
        </div>
        </div>
        )}
      </div>
    </>
  );
}