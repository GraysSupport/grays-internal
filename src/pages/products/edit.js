import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { filledText } from '../../utils/backorder'; // P62
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import ProductForm from '../../components/productform';
import { parseMaybeJson } from '../../utils/http';

export default function EditProductPage() {
  const { sku } = useParams();
  const navigate = useNavigate();
  const [product, setProduct] = useState(null);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }

    const fetchProduct = async () => {
      if (!sku) {
        toast.error('Missing SKU in URL');
        navigate('/products');
        return;
      }

      try {
        const res = await fetch(`/api/products?sku=${encodeURIComponent(sku)}`);
        const data = await parseMaybeJson(res);
        if (!res.ok) {
          const msg = data?.error || data?.raw || `HTTP ${res.status} while fetching product`;
          throw new Error(msg);
        }
        setProduct(data);
      } catch (err) {
        toast.error(err.message);
        navigate('/products');
      }
    };

    fetchProduct();
  }, [sku, navigate]);

  const handleUpdate = async (updatedForm) => {
    const toastId = toast.loading('Updating product...');
    try {
      const res = await fetch(`/api/products?sku=${encodeURIComponent(sku)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...updatedForm, loaded_stock: product?.stock ?? null }), // P62: never overwrite a newer stock
      });

      const data = await parseMaybeJson(res);
      toast.dismiss(toastId);

      if (!res.ok) {
        const msg = data?.error || data?.raw || 'Update failed';
        throw new Error(msg);
      }

      toast.success('Product updated!');
      const filled = filledText(data?.backordersFilled); // P62
      if (filled) toast.success(filled, { duration: 10000 });
      navigate('/products');
    } catch (err) {
      toast.error(err.message, { id: toastId });
    }
  };

  if (!product) {
    return (
      <div className="h-screen flex justify-center items-center bg-gray-100 text-gray-600">
        Loading product...
      </div>
    );
  }

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {/* max-sm:pt-16 clears the fixed Home/Back overlay above (F19 incr 2d). */}
      <div className="flex items-center justify-center min-h-screen bg-gray-100 max-sm:pt-16">
        <div className="bg-white p-6 rounded shadow-md w-full max-w-lg">
          <h1 className="text-xl font-bold mb-4 text-center">Edit Product: {sku}</h1>
          <ProductForm
            initialValues={product}
            onSubmit={handleUpdate}
            submitLabel="Save Changes"
          />
        </div>
      </div>
    </>
  );
}