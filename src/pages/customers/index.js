import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import CreateCustomerModal from '../../components/CreateCustomerModal';
import { useNavigate, Link } from 'react-router-dom';
import { blockWorkshop } from '../../components/WorkshopBlocked';

function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('All');
  const [currentPage, setCurrentPage] = useState(1);
  const [showModal, setShowModal] = useState(false);

  const CUSTOMERS_PER_PAGE = 20;
  const navigate = useNavigate();

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }
    fetchCustomers(); // only runs if user exists
  }, [navigate]);

  const fetchCustomers = async () => {
    toast.loading('Loading customers...', { id: 'customer-load' });
    try {
      const res = await fetch('/api/customers');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load customers');
      setCustomers(Array.isArray(data) ? data : []);
      toast.success('Customers loaded!', { id: 'customer-load' });
    } catch (err) {
      toast.error(err.message, { id: 'customer-load' });
    }
  };

  const filtered = customers.filter((c) => {
    const matchesSearch = `${c.name} ${c.email} ${c.phone}`
      .toLowerCase()
      .includes(searchTerm.toLowerCase());
    const matchesType = typeFilter === 'All' || c.customer_type === typeFilter;
    return matchesSearch && matchesType;
  });

  const totalPages = Math.ceil(filtered.length / CUSTOMERS_PER_PAGE) || 1;
  const currentCustomers = filtered.slice(
    (currentPage - 1) * CUSTOMERS_PER_PAGE,
    currentPage * CUSTOMERS_PER_PAGE
  );

  const goToPage = (page) => {
    if (page >= 1 && page <= totalPages) setCurrentPage(page);
  };

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {/* max-sm:pt-16 clears the fixed Home/Back overlay above (F19 incr 2d). */}
      <div className="min-h-screen bg-gray-100 p-6 max-sm:pt-16">
        <div className="flex items-center justify-between mb-4">
          <div className="flex-1 text-center">
            <h2 className="text-xl font-bold">Customers</h2>
          </div>
          <div className="flex-shrink-0">
            <button
              onClick={() => setShowModal(true)}
              className="bg-[#B50B1D] text-white px-4 py-2 rounded hover:bg-[#8f0917]"
            >
              + Add Customer
            </button>
          </div>
        </div>

        {showModal && (
          <CreateCustomerModal
            onClose={() => setShowModal(false)}
            onSuccess={() => {
              setShowModal(false);
              fetchCustomers();
            }}
          />
        )}

        <div className="mb-4 flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            placeholder="Search by name, email, or phone"
            className="p-2 border rounded w-full"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setCurrentPage(1);
            }}
          />
          <select
            className="p-2 border rounded w-full sm:w-48"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="All">All types</option>
            <option value="Individual">Individual</option>
            <option value="Business">Business</option>
          </select>
        </div>

        <div className="overflow-x-auto">
        <table className="w-full border text-sm">
          <thead className="bg-gray-100">
            <tr>
              <th className="border px-4 py-2">Name</th>
              <th className="border px-4 py-2">Type</th>
              <th className="border px-4 py-2">Email</th>
              <th className="border px-4 py-2">Phone</th>
              <th className="border px-4 py-2">Address</th>
              <th className="border px-4 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {currentCustomers.map((c) => (
              <tr key={c.id}>
                <td className="border px-4 py-2">
                  <Link to={`/customers/${c.id}`} className="text-blue-600 hover:underline">
                    {c.name}
                  </Link>
                </td>
                <td className="border px-4 py-2">
                  {c.customer_type && (
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${
                        c.customer_type === 'Business'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-gray-100 text-gray-700'
                      }`}
                    >
                      {c.customer_type}
                    </span>
                  )}
                </td>
                <td className="border px-4 py-2">{c.email}</td>
                <td className="border px-4 py-2">{c.phone}</td>
                <td className="border px-4 py-2">{c.address}</td>
                <td className="border px-4 py-2 text-blue-600 underline text-center">
                  <Link to={`/customers/${c.id}/edit`}>Edit</Link>
                </td>
              </tr>
            ))}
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
            disabled={currentPage === totalPages}
            className="px-3 py-1 border rounded disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </div>
    </>
  );
}

// G17 (Nick, 19 Oct 2026): not for workshop logins (technician / workshop / WK) — see WorkshopBlocked.
export default blockWorkshop(CustomersPage, 'Customers');
