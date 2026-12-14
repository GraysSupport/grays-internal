import { useEffect, useState } from 'react';
import { CONDITION_OPTIONS } from '../utils/productCondition'; // P34

// P34: a product loaded before database update 0020 has no `condition` key — then the field is
// hidden and never sent. On create, and once 0020 is applied, it shows ('' = not set).
const withCondition = (v) => (v && v.condition === null ? { ...v, condition: '' } : v);

export default function ProductForm({ initialValues, onSubmit, submitLabel = 'Save' }) {
  const [form, setForm] = useState(withCondition(initialValues) || {
    sku: '',
    brand: '',
    name: '',
    stock: '',
    price: '',
    condition: '',
  });
  const showCondition = !initialValues || Object.prototype.hasOwnProperty.call(initialValues, 'condition');
  const [brands, setBrands] = useState([]);

  useEffect(() => {
    if (initialValues) setForm(withCondition(initialValues));
  }, [initialValues]);

  useEffect(() => {
    fetch('/api/brands')
      .then(res => res.json())
      .then(data => setBrands(data))
      .catch(() => setBrands([]));
  }, []);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit({
      ...form,
      stock: parseInt(form.stock),
      price: parseFloat(form.price),
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <input
        type="text"
        name="sku"
        placeholder="SKU"
        value={form.sku}
        onChange={handleChange}
        className="w-full px-3 py-2 border rounded"
        required
        disabled={!!initialValues?.sku} // prevent editing SKU on update
      />
      <input
        type="text"
        name="name"
        placeholder="Name"
        value={form.name}
        onChange={handleChange}
        className="w-full px-3 py-2 border rounded"
        required
      />
      <select
        name="brand"
        value={form.brand}
        onChange={handleChange}
        className="w-full px-3 py-2 border rounded"
        required
      >
        <option value="">Select Brand</option>
        {brands.map((b) => (
          <option key={b.brand_id} value={b.brand_id}>
            {b.brand_name}
          </option>
        ))}
      </select>
      <input
        type="number"
        name="stock"
        placeholder="Stock"
        value={form.stock}
        onChange={handleChange}
        className="w-full px-3 py-2 border rounded"
        required
      />
      <input
        type="number"
        step="0.01"
        name="price"
        placeholder="Price"
        value={form.price}
        onChange={handleChange}
        className="w-full px-3 py-2 border rounded"
        required
      />
      {showCondition && (
        <div>
          <label htmlFor="product-condition" className="mb-1 block text-sm font-semibold text-gray-900">Condition</label>
          <select
            id="product-condition"
            name="condition"
            value={form.condition ?? ''}
            onChange={handleChange}
            className="w-full px-3 py-2 border rounded"
          >
            <option value="">Not set</option>
            {CONDITION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.value} — {o.label}</option>
            ))}
          </select>
        </div>
      )}
      {/* P40 (14 Dec 2026): Brand Red #B50B1D, the portal's only primary colour (was blue). */}
      <button
        type="submit"
        className="bg-[#B50B1D] text-white w-full py-2 rounded hover:bg-[#8f0917]"
      >
        {submitLabel}
      </button>
    </form>
  );
}
