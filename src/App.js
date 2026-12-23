import React, { useEffect } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';

import PwaPrompts from './components/PwaPrompts';
import Dashboard from './pages/dashboard';
import Register from './pages/register';
import LandingPage from './pages/landingpage';
import Settings from './pages/settings';
import Inbox from './pages/inbox';
import Leads from './pages/leads';
import AwaitingWorkorder from './pages/logistics/awaiting-workorder';
import Integrations from './pages/integrations';

import ProductsPage from './pages/products';
import EditProduct from './pages/products/edit';

import CustomersPage from './pages/customers';
import EditCustomerPage from './pages/customers/edit';
import CustomerDetailPage from './pages/customers/[id]';

import WaitlistPage from './pages/waitlist';
import CreateWaitlistPage from './pages/waitlist/create';

import CreateWorkorderPage from './pages/create_workorder';
import ActiveWorkordersPage from './pages/delivery_operations';
import WorkorderDetailPage from './pages/delivery_operations/workorder/[id]';
import CompletedOperationsPage from './pages/delivery_operations/completed-operations';

import ToBeBookedDeliveriesPage from './pages/delivery_operations/to-be-booked';
import BackordersPage from './pages/delivery_operations/backorders'; // P62
import WarrantyListPage from './pages/warranty'; // W1
import NewWarrantyTicketPage from './pages/warranty/new';
import WarrantyTicketPage from './pages/warranty/[id]';
import DeliverySchedulePage from './pages/delivery_operations/schedule';
import TempDeliveryRunPage from './pages/delivery_operations/temp-run';
import DeliveryQuotePage from './pages/delivery_quote'; // P37b — own side-panel item (owner, 11 Dec 2026)
import DeliveryRatesPage from './pages/delivery_quote/rates'; // P37c
import CompletedDeliveriesPage from './pages/delivery_operations/completed-deliveries';

import CurrentCollectionsPage from './pages/delivery_operations/current-collections';
import CompletedCollectionsPage from './pages/delivery_operations/completed-collections';
import CollectionDetailPage from './pages/delivery_operations/collections/[id]';

// Winnings 3PL — Peloton stock tab
import PelotonPage from './pages/peloton';
import WorkshopPage from './pages/workshop';
import ScanPage from './pages/scan';
import LotTrackerPage from './pages/lot-tracker';
import TechChecklistPage from './pages/tech-checklist';
import DirectorPage from './pages/director';
import { isPodiumEnabled } from './utils/featureFlags';
import { refreshTokenIfDue } from './utils/apiAuth';

// 28 Oct 2026: Podium screens are hidden until REACT_APP_FEATURE_PODIUM=true. While hidden,
// old bookmarks to them land on the dashboard instead of a blank page.
const PODIUM_PATHS = ['/inbox', '/leads', '/logistics/awaiting-workorder', '/integrations'];

function App() {
  const navigate = useNavigate();
  const podiumOn = isPodiumEnabled();

  useEffect(() => {
    const SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes

    const checkSession = () => {
      // Workshop kiosk user must never be auto-logged out
      const storedUser = JSON.parse(localStorage.getItem('user') || 'null');
      if (storedUser?.email === 'workshop@graysfitness.com.au') return;

      const expiry = parseInt(localStorage.getItem('sessionExpiry'), 10);
      if (!expiry || Date.now() > expiry) {
        logout();
        return;
      }
      // P7: someone is still working — renew the 1 h login before it runs out (no-op otherwise).
      refreshTokenIfDue();
    };

    const logout = async () => {
      const user = JSON.parse(localStorage.getItem('user'));
      if (user) {
        await fetch('/api/access-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: user.id,
            description: 'Session expired due to inactivity',
          }),
        });
      }

      localStorage.removeItem('token');
      localStorage.removeItem('user');
      localStorage.removeItem('sessionExpiry');
      navigate('/');
    };

    const resetSession = () => {
      const newExpiry = Date.now() + SESSION_TIMEOUT;
      localStorage.setItem('sessionExpiry', newExpiry.toString());
    };

    // Check session every 5 seconds
    const interval = setInterval(checkSession, 5000);

    // Reset session expiry on user activity
    const events = ['mousemove', 'keydown', 'click'];
    events.forEach((event) => window.addEventListener(event, resetSession));

    return () => {
      clearInterval(interval);
      events.forEach((event) => window.removeEventListener(event, resetSession));
    };
  }, [navigate]);

  return (
    <>
      <Toaster
        position="bottom-right"
        toastOptions={{
          style: {
            fontSize: '14px',
          },
        }}
      />
      <PwaPrompts />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/scan" element={<ScanPage />} />
        <Route path="/lot-tracker" element={<LotTrackerPage />} />
        <Route path="/tech-checklist" element={<TechChecklistPage />} />
        <Route path="/director" element={<DirectorPage />} />
        <Route path="/register" element={<Register />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/settings" element={<Settings />} />
        {podiumOn && (
          <>
            <Route path="/inbox" element={<Inbox />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/logistics/awaiting-workorder" element={<AwaitingWorkorder />} />
            <Route path="/integrations" element={<Integrations />} />
          </>
        )}
        {!podiumOn && PODIUM_PATHS.map((path) => (
          <Route key={path} path={path} element={<Navigate to="/dashboard" replace />} />
        ))}

        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/:sku/edit" element={<EditProduct />} />

        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/customers/:id" element={<CustomerDetailPage />} />
        <Route path="/customers/:id/edit" element={<EditCustomerPage />} />

        <Route path="/waitlist" element={<WaitlistPage />} />
        <Route path="/waitlist/create" element={<CreateWaitlistPage />} />

        <Route path="/create_workorder" element={<CreateWorkorderPage />} />
        <Route path="/delivery_operations" element={<ActiveWorkordersPage />} />
        <Route path="/delivery_operations/workorder/:id" element={<WorkorderDetailPage />} />
        <Route path="/delivery_operations/completed-operations" element={<CompletedOperationsPage />} />

        <Route path="delivery_operations/to-be-booked" element={<ToBeBookedDeliveriesPage />} />
        <Route path="delivery_operations/backorders" element={<BackordersPage />} />
        <Route path="delivery_operations/schedule" element={<DeliverySchedulePage />} />
        <Route path="delivery_operations/temp-run" element={<TempDeliveryRunPage />} />
        <Route path="/warranty" element={<WarrantyListPage />} />
        <Route path="/warranty/new" element={<NewWarrantyTicketPage />} />
        <Route path="/warranty/:id" element={<WarrantyTicketPage />} />
        <Route path="/delivery-quote" element={<DeliveryQuotePage />} />
        <Route path="/delivery-quote/rates" element={<DeliveryRatesPage />} />
        <Route path="delivery_operations/completed-deliveries" element={<CompletedDeliveriesPage />} />

        <Route path="delivery_operations/current-collections" element={<CurrentCollectionsPage />} />
        <Route path="delivery_operations/completed-collections" element={<CompletedCollectionsPage />} />
        <Route path="delivery_operations/collections/:id" element={<CollectionDetailPage />} />

        {/* Winnings 3PL — Peloton */}
        <Route path="/peloton" element={<PelotonPage />} />

        {/* Workshop kiosk display */}
        <Route path="/workshop" element={<WorkshopPage />} />

      </Routes>
    </>
  );
}

export default App;
