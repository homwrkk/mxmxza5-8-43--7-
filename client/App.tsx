import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import Header from "./components/layout/Header";
import Footer, { CompactFooter, useLegalAudience } from "./components/layout/Footer";
import ServicesFooter from "./components/layout/ServicesFooter";
import ServicesHomePage from "./pages/ServicesHomePage";
import HomePage from "./pages/HomePage";
import { supabase, useSupabaseAuth } from "./lib/supabase";
import { RewardsPointsProvider } from "./lib/rewardsPointsContext";
import {
  cacheHomeIdentity,
  getCachedHomeIdentity,
  clearCachedHomeIdentity,
  HomeRole,
} from "./lib/homeIdentity";
import ServicesProfilePage from "./pages/ServicesProfilePage";
import ProfilePage from "./pages/ProfilePage";
import BookingPage from "./pages/BookingPage";
import MenuPage from "./pages/MenuPage";
import FlutterwaveReturnPage from "./pages/FlutterwaveReturnPage";
import MenuManagementPage from "./pages/MenuManagementPage";
import StaffPortalPage from "./pages/StaffPortalPage";
import ManagementPage from "./pages/ManagementPage";
import TravelDeskPage from "./pages/TravelDeskPage";
import EventsPage from "./pages/EventsPage";
import SpecialEventOperationsPage from "./pages/SpecialEventOperationsPage";
import BlogPage from "./pages/BlogPage";
import ShopPage from "./pages/ShopPage";
import RegisterPage from "./pages/RegisterPage";
import LoginPage from "./pages/LoginPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import PrivacyPage from "./pages/PrivacyPage";
import PrivacyDraftPage from "./pages/PrivacyDraftPage";
import TermsPage from "./pages/TermsPage";
import RefundPolicyPage from "./pages/RefundPolicyPage";
import { getLegalOverlayBackground } from "./components/legal/LegalNavigation";
import RefundPolicyManagementPage from "./pages/RefundPolicyManagementPage";
import TasksPage from "./pages/TasksPage";
import ReportsPage from "./pages/ReportsPage";
import AccountsPage from "./pages/AccountsPage";
import BooksPage from "./pages/BooksPage";
import ReviewsPage from "./pages/ReviewsPage";
import ConciergePage from "./pages/ConciergePage";
import OffersPage from "./pages/OffersPage";
import HotelOffersPage from "./pages/HotelOffersPage";
import HotelOffersManagementPage from "./pages/HotelOffersManagementPage";
import HotelDetailsManagementPage from "./pages/HotelDetailsManagementPage";
import HotelSpaPage from "./pages/HotelSpaPage";
import HotelSpaManagementPage from "./pages/HotelSpaManagementPage";
import WorkersPage from "./pages/WorkersPage";
import { isWorkerRole } from "./lib/roles";
import BillingPlansPage from "./pages/BillingPlansPage";
import PaymentMethodPage from "./pages/PaymentMethodPage";
import PayoutMethodPage from "./pages/PayoutMethodPage";
import NotFound from "./pages/NotFound";
import PlaceholderPage from "./pages/PlaceholderPage";
import { Toaster } from "./components/ui/sonner";
import { Toaster as ToastRenderer } from "./components/ui/toaster";
import PlatformHotelsPage from "./pages/PlatformHotelsPage";
import FreeTrialBanner from "./components/layout/FreeTrialBanner";
import "./global.css";

const ConsultancyLandingPage = lazy(() => import("./pages/ConsultancyLandingPage"));

function RoleAwareHomePage() {
  const cachedIdentity = getCachedHomeIdentity();
  const [role, setRole] = useState<HomeRole>(cachedIdentity?.role ?? "guest");
  const [displayName, setDisplayName] = useState(cachedIdentity?.displayName ?? "Special Guest");
  const [isReady, setIsReady] = useState(Boolean(cachedIdentity));
  const { session, initialized: authInitialized } = useSupabaseAuth();

  useEffect(() => {
    let active = true;

    const setGuestIdentity = () => {
      if (!active) return;
      clearCachedHomeIdentity();
      setRole("guest");
      setDisplayName("Special Guest");
      setIsReady(true);
    };

    const loadHomeIdentity = async (user: { id: string } | null) => {
      if (!user) {
        setGuestIdentity();
        return;
      }

      const { data: profile } = await supabase
        .from("user_profiles")
        .select("role, first_name, last_name")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!active) return;

      const profileRole = profile?.role as HomeRole | undefined;
      const nextRole: HomeRole = profileRole === "manager"
        ? "manager"
        : isWorkerRole(profileRole)
          ? "worker"
          : "guest";
      const fullName = [profile?.first_name, profile?.last_name]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(" ");

      const nextDisplayName = fullName ||
        (nextRole === "manager"
          ? "Manager"
          : nextRole === "worker"
            ? "Worker"
            : "Special Guest");

      cacheHomeIdentity({ role: nextRole, displayName: nextDisplayName });
      setRole(nextRole);
      setDisplayName(nextDisplayName);
      setIsReady(true);
    };

    if (authInitialized) {
      void loadHomeIdentity(session?.user ?? null).catch(setGuestIdentity);
    }

    return () => {
      active = false;
    };
  }, [authInitialized, session?.user.id]);

  if (!isReady) {
    return <div className="min-h-screen" aria-busy="true" />;
  }

  if (role === "guest") {
    return <><HomePage displayName={displayName} /><Footer /></>;
  }

  return <><ServicesHomePage role={role === "manager" ? "manager" : "worker"} displayName={displayName} /><ServicesFooter audience={role === "manager" ? "manager" : "worker"} /></>;
}

function RoleAwareProfilePage() {
  const { session, initialized: authInitialized } = useSupabaseAuth();
  const userId = session?.user.id ?? null;
  const [isGuest, setIsGuest] = useState<boolean | null>(null);

  useEffect(() => {
    if (!authInitialized) return;
    let active = true;

    if (!userId) {
      setIsGuest(true);
      return;
    }

    supabase
      .from("user_profiles")
      .select("role")
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data: profile, error }) => {
        if (!active) return;
        if (error) {
          console.error("Unable to determine profile role:", error);
          setIsGuest(true);
          return;
        }
        const role = profile?.role as string | undefined;
        setIsGuest(role !== "manager" && !isWorkerRole(role));
      });

    return () => {
      active = false;
    };
  }, [authInitialized, userId]);

  if (isGuest === null) {
    return <div className="min-h-screen" aria-busy="true" />;
  }

  return isGuest ? <ProfilePage /> : <ServicesProfilePage />;
}

function RouteAwareFooter({ pathname }: { pathname: string }) {
  const audience = useLegalAudience();
  const guestFooterPaths = [
    "/book",
    "/menu",
    "/travel",
    "/events",
    "/blog",
    "/shop",
    "/reviews",
    "/concierge",
    "/offers",
    "/spa",
    "/fitness",
  ];
  const serviceFooterPaths = [
    "/staff",
    "/management",
    "/platform/hotels",
    "/tasks",
    "/reports",
    "/accounts",
    "/books",
    "/workers",
    "/billing",
    "/offers/manage",
    "/spa/manage",
    "/hotel-details/manage",
    "/refund-policy/manage",
  ];
  const matchesPath = (paths: string[]) => paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  if (audience === null) return null;
  if (pathname.startsWith("/events/operations/")) return <CompactFooter audience={audience} />;
  if (matchesPath(serviceFooterPaths)) return <CompactFooter audience={audience} />;
  if (matchesPath(guestFooterPaths)) return <CompactFooter audience={audience} />;
  return null;
}

const legalRoutes = (
  <>
    <Route path="/privacy" element={<PrivacyPage audience="guest" />} />
    <Route path="/privacy/staff" element={<PrivacyPage audience="staff" />} />
    <Route path="/privacy/manager" element={<PrivacyPage audience="manager" />} />
    <Route path="/terms" element={<TermsPage audience="guest" />} />
    <Route path="/terms/staff" element={<TermsPage audience="worker" />} />
    <Route path="/terms/manager" element={<TermsPage audience="manager" />} />
    <Route path="/refunds" element={<RefundPolicyPage />} />
  </>
);

function AppShell() {
  const location = useLocation();
  const authFragment = new URLSearchParams(location.hash.slice(1));
  const hasSupabaseAuthCallback = ["access_token", "error", "error_description"].some((key) => authFragment.has(key));
  const isViewportAuthPage = ["/login", "/forgot-password"].includes(location.pathname);
  const legalOverlayBackground = getLegalOverlayBackground(location);
  const isLegalOverlayOpen = legalOverlayBackground !== null;
  const isConsultancyLanding = location.pathname === "/consultancy";

  const savedScrollY = useRef(0);

  useEffect(() => {
    if (!isLegalOverlayOpen) return;
    savedScrollY.current = window.scrollY;
    return () => window.scrollTo(0, savedScrollY.current);
  }, [isLegalOverlayOpen]);

  useEffect(() => {
    if (isLegalOverlayOpen) window.scrollTo(0, 0);
  }, [location.pathname, isLegalOverlayOpen]);

  return (
    <div className={`bg-background flex flex-col ${isViewportAuthPage ? "h-[100dvh] overflow-hidden" : "min-h-screen"}`}>
      {!isConsultancyLanding && <Header />}
      {!isConsultancyLanding && !isViewportAuthPage && <FreeTrialBanner />}
      <main className={isViewportAuthPage ? "min-h-0 flex-1 overflow-hidden" : "flex-1"}>
        <div hidden={isLegalOverlayOpen} inert={isLegalOverlayOpen} className={isViewportAuthPage ? "h-full min-h-0" : undefined}>
          <Routes location={legalOverlayBackground ?? location}>
            <Route
              path="/"
              element={
                new URLSearchParams(location.search).get("oauth") === "google" ||
                hasSupabaseAuthCallback
                  ? <RegisterPage />
                  : <RoleAwareHomePage />
              }
            />
            <Route path="/consultancy" element={<Suspense fallback={<div aria-busy="true" className="min-h-screen bg-[#f7f5ef]" />}><ConsultancyLandingPage /></Suspense>} />
            <Route path="/book" element={<BookingPage />} />
            <Route path="/menu" element={<MenuPage />} />
            <Route path="/checkout/flutterwave-return" element={<FlutterwaveReturnPage />} />
            <Route path="/staff/menu" element={<MenuManagementPage />} />
            <Route path="/profile" element={<RoleAwareProfilePage />} />
            <Route path="/staff" element={<StaffPortalPage />} />
            <Route path="/management" element={<ManagementPage />} />
            <Route path="/platform/hotels" element={<PlatformHotelsPage />} />
            <Route path="/travel" element={<TravelDeskPage />} />
            <Route path="/events/operations/:eventId" element={<SpecialEventOperationsPage />} />
            <Route path="/events" element={<EventsPage />} />
            <Route path="/workers" element={<WorkersPage />} />
            <Route path="/blog" element={<BlogPage />} />
            <Route path="/shop" element={<ShopPage />} />
            <Route path="/register" element={<RegisterPage />} />
            {legalRoutes}
            <Route path="/privacy-draft" element={<PrivacyDraftPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/tasks/*" element={<TasksPage />} />
            <Route path="/tasks/new" element={<TasksPage />} />
            <Route path="/tasks/list" element={<TasksPage />} />
            <Route path="/tasks/chat" element={<TasksPage />} />
            <Route path="/reports/*" element={<ReportsPage />} />
            <Route path="/reports/tasks" element={<ReportsPage />} />
            <Route path="/reports/performance" element={<ReportsPage />} />
            <Route path="/reports/vendors" element={<ReportsPage />} />
            <Route path="/books" element={<BooksPage />} />
            <Route path="/accounts/*" element={<AccountsPage />} />
            <Route path="/accounts/vendors" element={<AccountsPage />} />
            <Route path="/accounts/quotes" element={<AccountsPage />} />
            <Route path="/accounts/billing" element={<AccountsPage />} />
            <Route path="/billing/plans" element={<BillingPlansPage />} />
            <Route path="/billing/payment-methods" element={<PaymentMethodPage />} />
            <Route path="/billing/payout-methods" element={<PayoutMethodPage />} />
            <Route path="/reviews" element={<ReviewsPage />} />
            <Route path="/concierge" element={<ConciergePage />} />
            <Route path="/offers" element={<HotelOffersPage />} />
            <Route path="/offers/manage" element={<HotelOffersManagementPage />} />
            <Route path="/hotel-details/manage" element={<HotelDetailsManagementPage />} />
            <Route path="/refund-policy/manage" element={<RefundPolicyManagementPage />} />
            <Route path="/offers-dev" element={<OffersPage />} />
            <Route path="/spa" element={<HotelSpaPage />} />
            <Route path="/spa/manage" element={<HotelSpaManagementPage />} />
            <Route path="/fitness" element={<PlaceholderPage section="Fitness Center" />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </div>
        {isLegalOverlayOpen && <Routes>{legalRoutes}</Routes>}
      </main>
      <RouteAwareFooter pathname={(legalOverlayBackground ?? location).pathname} />
      <Toaster />
      <ToastRenderer />
    </div>
  );
}

function App() {
  return (
    <RewardsPointsProvider>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </ThemeProvider>
    </RewardsPointsProvider>
  );
}

export default App;
