import React, { useEffect, useRef, useState } from "react";
import { Fragment } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { LegalLink } from "../components/legal/LegalNavigation";
import {
  Crown,
  User,
  Mail,
  Lock,
  Phone,
  Calendar,
  MapPin,
  CreditCard,
  Star,
  Shield,
  CheckCircle,
  Eye,
  EyeOff,
  Settings,
  AlertCircle,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { Badge } from "../components/ui/badge";
import { supabase } from "../lib/supabase";
import { taxEntityTypes } from "../lib/booksTaxSummary";
import { BOOKS_SUPPORTED_CURRENCIES } from "../lib/booksCurrency";
import { getSafeReturnPath } from "../lib/authRedirect";
import type { User as SupabaseUser } from "@supabase/supabase-js";

type RegistrationRole = "guest" | "manager" | "worker";

type GoogleSignupDraft = {
  role: RegistrationRole;
  serviceType: string;
  serviceCategory: "internal" | "external" | "";
  booksBaseCurrency: string;
  menuAccessRole: "none" | "chef" | "food_beverage_manager";
  startedAt: number;
  nonce: string;
};

const googleSignupDraftKey = "pending-google-registration";

const parseGoogleSignupDraft = (raw: string | null, nonce: string): GoogleSignupDraft | null => {
  try {
    const draft = JSON.parse(raw || "null");
    if (!draft || draft.nonce !== nonce || !["guest", "manager", "worker"].includes(draft.role)) return null;

    return {
      role: draft.role,
      serviceType: typeof draft.serviceType === "string" ? draft.serviceType : "",
      serviceCategory: ["internal", "external"].includes(draft.serviceCategory)
        ? draft.serviceCategory
        : "",
      booksBaseCurrency: BOOKS_SUPPORTED_CURRENCIES.includes(draft.booksBaseCurrency)
        ? draft.booksBaseCurrency
        : "UGX",
      menuAccessRole: ["none", "chef", "food_beverage_manager"].includes(draft.menuAccessRole)
        ? draft.menuAccessRole
        : "none",
      startedAt:
        typeof draft.startedAt === "number" &&
        Number.isFinite(draft.startedAt) &&
        draft.startedAt >= Date.now() - 30 * 60 * 1000 &&
        draft.startedAt <= Date.now() + 30 * 1000
          ? draft.startedAt
          : 0,
      nonce: draft.nonce,
    };
  } catch {
    return null;
  }
};

const loadGoogleSignupDraft = (nonce: string): GoogleSignupDraft | null => {
  try {
    return parseGoogleSignupDraft(localStorage.getItem(`${googleSignupDraftKey}:${nonce}`), nonce);
  } catch {
    return null;
  }
};

const removeGoogleSignupDraft = (nonce: string) => {
  try {
    localStorage.removeItem(`${googleSignupDraftKey}:${nonce}`);
  } catch {
    return;
  }
};

const legalPathsForRole = (role: RegistrationRole | "") =>
  role === "manager"
    ? { terms: "/terms/manager", privacy: "/privacy/manager" }
    : role === "worker"
      ? { terms: "/terms/staff", privacy: "/privacy/staff" }
      : { terms: "/terms", privacy: "/privacy" };

const getGoogleIdentityFields = (user: SupabaseUser) => {
  const metadata = user.user_metadata || {};
  const fullName = typeof metadata.full_name === "string"
    ? metadata.full_name
    : typeof metadata.name === "string" ? metadata.name : "";
  const nameParts = fullName.trim().split(/\s+/);

  return {
    firstName: typeof metadata.given_name === "string" ? metadata.given_name : nameParts[0] || "",
    lastName: typeof metadata.family_name === "string" ? metadata.family_name : nameParts.slice(1).join(" "),
    email: user.email || "",
  };
};

const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = getSafeReturnPath(searchParams.get("returnTo"), window.location.origin);
  const [step, setStep] = useState<
    "role" | "info" | "preferences" | "verification" | "complete"
  >(() => new URLSearchParams(window.location.search).get("oauth") === "google" ? "info" : "role");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [formData, setFormData] = useState({
    // User Role
    role: "" as "guest" | "manager" | "worker" | "",
    // Worker Fields
    serviceType: "",
    serviceCategory: "" as "internal" | "external" | "",
    booksBaseCurrency: "UGX",
    menuAccessRole: "none" as "none" | "chef" | "food_beverage_manager",
    // Personal Information
    organizationName: "",
    hotelStarRating: "",
    taxEntityType: "",
    buyerBusinessName: "",
    buyerTin: "",
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    dateOfBirth: "",
    password: "",
    confirmPassword: "",
    // Address
    address: "",
    city: "",
    state: "",
    zipCode: "",
    country: "",
    // Preferences
    roomPreferences: {
      bedType: "",
      floor: "",
      view: "",
      smokingPreference: "non-smoking",
    },
    dietaryRestrictions: "",
    specialRequests: "",
    interests: [] as string[],
    // Communication
    emailNotifications: true,
    smsNotifications: false,
    marketingEmails: true,
    termsAcceptedAt: null as string | null,
    referralCode: new URLSearchParams(window.location.search).get("ref") || "",
  });

  const [errors, setErrors] = useState<{ [key: string]: string }>({});
  const [isLoading, setIsLoading] = useState(false);
  const [signupError, setSignupError] = useState<string | null>(null);
  const [isGoogleSignup, setIsGoogleSignup] = useState(false);
  const googleCallbackHandled = useRef(false);
  const legalPaths = legalPathsForRole(formData.role);

  useEffect(() => {
    const hasGoogleCallback = searchParams.get("oauth") === "google";
    const hasGoogleLogin = searchParams.get("googleLogin") === "1";
    const authFragment = new URLSearchParams(window.location.hash.slice(1));
    const hasImplicitSession = authFragment.has("access_token");
    const oauthError = searchParams.get("error_description") || searchParams.get("error") ||
      authFragment.get("error_description") || authFragment.get("error");
    if ((!hasGoogleCallback && !hasGoogleLogin && !hasImplicitSession && !oauthError) || googleCallbackHandled.current) return;
    googleCallbackHandled.current = true;
    if (hasGoogleCallback) setStep("info");

    const oauthNonce = searchParams.get("oauthNonce") || "";
    const draft = oauthNonce ? loadGoogleSignupDraft(oauthNonce) : null;
    const clearDraft = () => {
      if (oauthNonce) removeGoogleSignupDraft(oauthNonce);
    };
    const cleanCallbackUrl = () => {
      const callbackParams = new URLSearchParams(searchParams);
      ["oauth", "oauthNonce", "googleLogin", "code", "state", "error", "error_description", "error_code", "error_uri"].forEach((key) =>
        callbackParams.delete(key),
      );
      navigate(`/register${callbackParams.size ? `?${callbackParams}` : ""}`, { replace: true });
    };

    const finishGoogleSignup = async () => {
      if (oauthError) {
        clearDraft();
        setSignupError(oauthError);
        cleanCallbackUrl();
        return;
      }

      const { data, error } = await supabase.auth.getSession();
      const session = data.session;
      if (error || !session) {
        clearDraft();
        setSignupError(error?.message || "Google sign-in did not complete. Please try again.");
        cleanCallbackUrl();
        return;
      }

      const linkedProviders = session.user.app_metadata?.providers;
      const isGoogleIdentity = session.user.app_metadata?.provider === "google" ||
        (Array.isArray(linkedProviders) && linkedProviders.includes("google")) ||
        session.user.identities?.some((identity) => identity.provider === "google");
      if (!isGoogleIdentity) {
        clearDraft();
        setSignupError("Google sign-in could not be verified. Please try again.");
        cleanCallbackUrl();
        return;
      }

      if (!draft || !draft.startedAt) {
        if (hasGoogleLogin || (hasImplicitSession && !hasGoogleCallback)) {
          setFormData((prev) => ({ ...prev, ...getGoogleIdentityFields(session.user) }));
          setIsGoogleSignup(true);
          setStep("role");
          setSignupError(null);
          cleanCallbackUrl();
          return;
        }

        clearDraft();
        setSignupError("Your Google registration could not be resumed. Please select your account type and try again.");
        cleanCallbackUrl();
        return;
      }

      clearDraft();
      const createdAt = Date.parse(session.user.created_at);
      const existingAccount = !Number.isFinite(createdAt) || createdAt < draft.startedAt;
      if (existingAccount) {
        navigate(returnTo, { replace: true });
        return;
      }

      setFormData((prev) => ({
        ...prev,
        role: draft.role,
        serviceType: draft.serviceType,
        serviceCategory: draft.serviceCategory,
        booksBaseCurrency: draft.booksBaseCurrency,
        menuAccessRole: draft.menuAccessRole,
        ...getGoogleIdentityFields(session.user),
      }));
      setIsGoogleSignup(true);
      cleanCallbackUrl();
    };

    void finishGoogleSignup().catch((error) => {
      clearDraft();
      setSignupError(error instanceof Error ? error.message : "Google sign-in could not be completed.");
      cleanCallbackUrl();
    });
  }, [navigate, returnTo, searchParams]);

  const interestOptions = [
    "Fine Dining",
    "Spa & Wellness",
    "Business Travel",
    "Fitness & Recreation",
    "Local Experiences",
    "Shopping",
    "Entertainment",
    "Family Activities",
    "Romantic Getaways",
    "Adventure Tours",
  ];

  const validateStep = (currentStep: string) => {
    const newErrors: { [key: string]: string } = {};

    if (currentStep === "role") {
      if (!formData.role) {
        newErrors.role = "Please select a user role";
      }
      if (formData.role === "worker") {
        if (!formData.serviceType.trim()) {
          newErrors.serviceType = "Service type is required";
        }
        if (!formData.serviceCategory) {
          newErrors.serviceCategory = "Service category is required";
        }
      }
    }

    if (currentStep === "info") {
      if (formData.role === "manager" && !formData.organizationName.trim()) {
        newErrors.organizationName = "Organization name is required for managers";
      }
      if (!formData.firstName.trim())
        newErrors.firstName = "First name is required";
      if (!formData.lastName.trim())
        newErrors.lastName = "Last name is required";
      if (!formData.email.trim()) {
        newErrors.email = "Email is required";
      } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
        newErrors.email = "Email is invalid";
      }
      if (!formData.phone.trim()) newErrors.phone = "Phone number is required";
      if (!isGoogleSignup) {
        if (!formData.password) {
          newErrors.password = "Password is required";
        } else if (formData.password.length < 8) {
          newErrors.password = "Password must be at least 8 characters";
        }
        if (formData.password !== formData.confirmPassword) {
          newErrors.confirmPassword = "Passwords do not match";
        }
      }
    }

    if (currentStep === "verification" && !formData.termsAcceptedAt) {
      newErrors.termsAcceptedAt = "Please accept the Terms of Service and Privacy Policy to continue";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleGoogleSignup = async () => {
    if (!formData.role) {
      setSignupError("Please select an account type first.");
      return;
    }
    setIsLoading(true);
    setSignupError(null);

    const nonce = crypto.randomUUID();
    const draft: GoogleSignupDraft = {
      role: formData.role,
      serviceType: formData.serviceType,
      serviceCategory: formData.serviceCategory,
      booksBaseCurrency: formData.booksBaseCurrency,
      menuAccessRole: formData.menuAccessRole,
      startedAt: Date.now(),
      nonce,
    };

    try {
      localStorage.setItem(`${googleSignupDraftKey}:${nonce}`, JSON.stringify(draft));
      const redirectUrl = new URL("/register", window.location.origin);
      redirectUrl.searchParams.set("oauth", "google");
      redirectUrl.searchParams.set("oauthNonce", nonce);
      redirectUrl.searchParams.set("returnTo", returnTo);
      if (formData.referralCode.trim()) {
        redirectUrl.searchParams.set("ref", formData.referralCode.trim());
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: redirectUrl.toString() },
      });
      if (error) throw error;
    } catch (error) {
      removeGoogleSignupDraft(nonce);
      setSignupError(error instanceof Error ? error.message : "Unable to continue with Google.");
      setIsLoading(false);
    }
  };

  const handleNext = async () => {
    if (validateStep(step)) {
      switch (step) {
        case "role":
          setStep("info");
          break;
        case "info":
          setStep("preferences");
          break;
        case "preferences":
          setStep("verification");
          break;
        case "verification":
          // Sign up the user in Supabase
          await handleSignup();
          break;
      }
    }
  };

  const handleSignup = async () => {
    setIsLoading(true);
    setSignupError(null);

    try {
      const userMetadata = {
        organization_name: formData.role === "manager" ? formData.organizationName : null,
        hotel_star_rating: formData.role === "manager" && formData.hotelStarRating ? Number(formData.hotelStarRating) : null,
        tax_entity_type: (formData.role === "manager" || formData.role === "worker") ? formData.taxEntityType || null : null,
        buyer_business_name: formData.buyerBusinessName.trim() || null,
        buyer_tin: formData.buyerTin.trim() || null,
        first_name: formData.firstName,
        last_name: formData.lastName,
        phone: formData.phone,
        role: formData.role,
        books_base_currency: formData.role === "worker" ? formData.booksBaseCurrency : null,
        service_type: formData.serviceType || null,
        service_category: formData.serviceCategory || null,
        menu_access_role: formData.menuAccessRole || null,
        referral_code: formData.referralCode.trim().toUpperCase() || null,
        terms_accepted_at: formData.termsAcceptedAt,
      };

      let userId: string;
      let accessToken: string | null;

      if (isGoogleSignup) {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) {
          throw new Error(error?.message || "Your Google session expired. Please sign in again.");
        }

        const { error: metadataError } = await supabase.auth.updateUser({ data: userMetadata });
        if (metadataError) throw metadataError;

        userId = data.session.user.id;
        accessToken = data.session.access_token;
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: formData.email,
          password: formData.password,
          options: {
            emailRedirectTo: new URL(returnTo, window.location.origin).toString(),
            data: userMetadata,
          },
        });

        if (error) throw error;
        if (!data.user) throw new Error("Failed to create user account");

        userId = data.user.id;
        accessToken = data.session?.access_token ?? null;
      }

      const profileData: Record<string, any> = {
        user_id: userId,
        organization_name: formData.role === "manager" ? formData.organizationName.trim() : null,
        hotel_star_rating: formData.role === "manager" && formData.hotelStarRating ? Number(formData.hotelStarRating) : null,
        tax_entity_type: (formData.role === "manager" || formData.role === "worker") ? formData.taxEntityType || null : null,
        buyer_business_name: formData.buyerBusinessName.trim() || null,
        buyer_tin: formData.buyerTin.trim() || null,
        first_name: formData.firstName,
        last_name: formData.lastName,
        email: formData.email,
        phone: formData.phone,
        role: formData.role,
        books_base_currency: formData.role === "worker" ? formData.booksBaseCurrency : null,
        terms_accepted_at: formData.termsAcceptedAt,
      };

      if (formData.role === "worker") {
        profileData.service_type = formData.serviceType;
        profileData.service_category = formData.serviceCategory;
        profileData.menu_access_role = formData.menuAccessRole;
        profileData.menu_access_approved = false;
      }

      if (accessToken) {
        const { error: profileError } = await supabase
          .from("user_profiles")
          .upsert(profileData, { onConflict: "user_id" });

        if (profileError) {
          throw new Error(`Account created, but profile setup failed: ${profileError.message}`);
        }

        if (isGoogleSignup && formData.referralCode.trim()) {
          const { error: referralError } = await supabase.rpc("apply_hotel_loyalty_referral", {
            supplied_code: formData.referralCode.trim().toUpperCase(),
          });
          if (referralError) throw referralError;
        }

        if (formData.role === "worker") {
          const bindingResponse = await fetch("/api/hotel-worker-binding", {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}` },
          }).catch(() => null);
          if (!bindingResponse?.ok) {
            console.error("Worker hotel link was not saved at signup");
          }
        }
      }

      if (accessToken) {
        navigate(returnTo, { replace: true });
      } else {
        setStep("complete");
      }
    } catch (error) {
      console.error("Signup error:", error);
      setSignupError(error instanceof Error ? error.message : "An error occurred during signup");
    } finally {
      setIsLoading(false);
    }
  };

  const handleInterestToggle = (interest: string) => {
    setFormData((prev) => ({
      ...prev,
      interests: prev.interests.includes(interest)
        ? prev.interests.filter((i) => i !== interest)
        : [...prev.interests, interest],
    }));
  };

  const renderRoleSelection = () => (
    <div className="space-y-6">
      <div className="text-center mb-8">
        <h2 className="text-2xl font-bold text-sheraton-navy mb-2">
          Choose Your Account Type
        </h2>
        <p className="text-muted-foreground">
          Select the role that best describes you to personalize your experience
        </p>
        <p className="mt-3 text-sm text-sheraton-navy">
          Guests, managers, and external vendors start a 14-day free trial when they create their account. No credit card required.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Guest Role */}
        <button
          type="button"
          onClick={() =>
            setFormData((prev) => ({
              ...prev,
              role: "guest",
              serviceType: "",
              serviceCategory: "",
              menuAccessRole: "none",
            }))
          }
          className={`p-6 rounded-lg border-2 transition-all ${
            formData.role === "guest"
              ? "border-sheraton-gold bg-sheraton-cream"
              : "border-border bg-card hover:border-sheraton-gold"
          }`}
        >
          <div className="text-4xl mb-3">👤</div>
          <h3 className="font-bold text-sheraton-navy mb-2">Guest</h3>
          <p className="text-sm text-muted-foreground">
            I'm a guest booking a stay or dining experience
          </p>
          {formData.role === "guest" && (
            <div className="mt-4 text-sheraton-gold font-semibold">✓ Selected</div>
          )}
        </button>

        {/* Manager Role */}
        <button
          type="button"
          onClick={() =>
            setFormData((prev) => ({
              ...prev,
              role: "manager",
              serviceType: "",
              serviceCategory: "",
              menuAccessRole: "none",
            }))
          }
          className={`p-6 rounded-lg border-2 transition-all ${
            formData.role === "manager"
              ? "border-sheraton-gold bg-sheraton-cream"
              : "border-border bg-card hover:border-sheraton-gold"
          }`}
        >
          <div className="text-4xl mb-3">👔</div>
          <h3 className="font-bold text-sheraton-navy mb-2">Manager</h3>
          <p className="text-sm text-muted-foreground">
            I manage hotel operations and teams
          </p>
          {formData.role === "manager" && (
            <div className="mt-4 text-sheraton-gold font-semibold">✓ Selected</div>
          )}
        </button>

        {/* Worker Role */}
        <button
          type="button"
          onClick={() =>
            setFormData((prev) => ({
              ...prev,
              role: "worker",
            }))
          }
          className={`p-6 rounded-lg border-2 transition-all ${
            formData.role === "worker"
              ? "border-sheraton-gold bg-sheraton-cream"
              : "border-border bg-card hover:border-sheraton-gold"
          }`}
        >
          <div className="text-4xl mb-3">🔧</div>
          <h3 className="font-bold text-sheraton-navy mb-2">Worker</h3>
          <p className="text-sm text-muted-foreground">
            I provide services (internal staff or external vendor)
          </p>
          {formData.role === "worker" && (
            <div className="mt-4 text-sheraton-gold font-semibold">✓ Selected</div>
          )}
        </button>
      </div>

      {/* Worker Details */}
      {formData.role === "worker" && (
        <div className="bg-sheraton-cream rounded-lg p-6 space-y-4">
          <h3 className="font-semibold text-sheraton-navy">Worker Details</h3>

          <div className="space-y-2">
            <label htmlFor="booksBaseCurrency" className="block text-sm font-medium">Books reporting currency</label>
            <select
              id="booksBaseCurrency"
              value={formData.booksBaseCurrency}
              onChange={(event) => setFormData((prev) => ({ ...prev, booksBaseCurrency: event.target.value }))}
              className="w-full rounded-md border border-gray-300 px-3 py-2"
            >
              {BOOKS_SUPPORTED_CURRENCIES.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">Choose the currency for your Books workspace. This does not change the currency agreed for task payouts.</p>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-medium">Service Type *</label>
            <input
              type="text"
              placeholder="e.g., Plumbing, Electrical, Housekeeping, Maintenance"
              value={formData.serviceType}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  serviceType: e.target.value,
                }))
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
            />
            {errors.serviceType && (
              <p className="text-red-500 text-sm">{errors.serviceType}</p>
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-medium">Service Category *</label>
            <select
              value={formData.serviceCategory}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  serviceCategory: e.target.value as "internal" | "external" | "",
                }))
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="">Select category</option>
              <option value="internal">Internal Staff</option>
              <option value="external">External Vendor</option>
            </select>
            {errors.serviceCategory && (
              <p className="text-red-500 text-sm">{errors.serviceCategory}</p>
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-medium">Menu Management Access</label>
            <select
              value={formData.menuAccessRole}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  menuAccessRole: e.target.value as "none" | "chef" | "food_beverage_manager",
                }))
              }
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="none">No menu management access</option>
              <option value="chef">Chef / Culinary Staff</option>
              <option value="food_beverage_manager">Food & Beverage Manager</option>
            </select>
            <p className="text-xs text-muted-foreground">
              Only designated culinary or food-service staff can publish and manage dishes.
            </p>
          </div>
        </div>
      )}

      {errors.role && (
        <p className="rounded bg-red-50 p-3 text-center text-sm text-red-600 dark:bg-red-950/40 dark:text-red-300">
          {errors.role}
        </p>
      )}
    </div>
  );

  const renderPersonalInfo = () => (
    <div className="space-y-6">
      <div className="text-center mb-8">
        <h2 className="text-2xl font-bold text-sheraton-navy mb-2">
          Create Your Special Account
        </h2>
        <p className="text-muted-foreground">
          Join the Sheraton Special family and unlock exclusive privileges
        </p>
      </div>

      {signupError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {signupError}
        </div>
      )}

      {!isGoogleSignup ? (
        <div className="space-y-4">
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full"
            onClick={handleGoogleSignup}
            disabled={isLoading}
          >
            <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
              <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.2H24v7.9h11a9.4 9.4 0 0 1-4.1 6.2l6.6 5.1c3.9-3.6 6.1-8.9 6.1-15Z" />
              <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 1.9-6.9 1.9-5.3 0-9.8-3.6-11.4-8.4l-6.8 5.2C9.2 39.4 16 44 24 44Z" />
              <path fill="#FBBC05" d="M12.6 27.5a12 12 0 0 1 0-7l-6.8-5.2a20 20 0 0 0 0 17.4l6.8-5.2Z" />
              <path fill="#EA4335" d="M24 12.1c3 0 5.7 1 7.8 3l5.9-5.9C34.1 6 29.5 4 24 4 16 4 9.2 8.6 5.8 15.3l6.8 5.2c1.6-4.8 6.1-8.4 11.4-8.4Z" />
            </svg>
            {isLoading ? "Opening Google..." : "Continue with Google"}
          </Button>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            <span>or continue with email</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
          <CheckCircle className="h-4 w-4 shrink-0" />
          Email verified with Google. Complete the remaining account details below.
        </div>
      )}

      {formData.role === "manager" && (
        <div>
          <label className="block text-sm font-medium mb-2">Organization Name *</label>
          <Input
            value={formData.organizationName}
            onChange={(e) => setFormData((prev) => ({ ...prev, organizationName: e.target.value }))}
            className={errors.organizationName ? "border-red-500" : ""}
            placeholder="Hotel, restaurant, or organization name"
          />
          {errors.organizationName && <p className="text-red-500 text-sm mt-1">{errors.organizationName}</p>}
          <label htmlFor="hotelStarRating" className="mt-4 block text-sm font-medium mb-2">Official hotel star classification</label>
          <select
            id="hotelStarRating"
            value={formData.hotelStarRating}
            onChange={(e) => setFormData((prev) => ({ ...prev, hotelStarRating: e.target.value }))}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="">Not classified / not applicable</option>
            {[1, 2, 3, 4, 5].map((rating) => (
              <option key={rating} value={String(rating)}>{rating}-star hotel</option>
            ))}
          </select>
          <p className="mt-1 text-xs text-muted-foreground">This classification determines Local Hotel Tax on room bookings.</p>
          <label htmlFor="taxEntityType" className="mt-4 block text-sm font-medium mb-2">Organization tax entity type</label>
          <select
            id="taxEntityType"
            value={formData.taxEntityType}
            onChange={(e) => setFormData((prev) => ({ ...prev, taxEntityType: e.target.value }))}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="">Select later</option>
            {taxEntityTypes.map((entityType) => <option key={entityType.value} value={entityType.value}>{entityType.label}</option>)}
          </select>
          <p className="mt-1 text-xs text-muted-foreground">Used to present the relevant income-tax setup in Books. You can change it later.</p>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label htmlFor="buyerBusinessName" className="block text-sm font-medium mb-2">Business name (optional)</label>
          <Input
            id="buyerBusinessName"
            value={formData.buyerBusinessName}
            onChange={(e) => setFormData((prev) => ({ ...prev, buyerBusinessName: e.target.value }))}
            placeholder="Only if you buy for a business"
          />
        </div>
        {formData.role === "worker" && (
          <div>
            <label htmlFor="taxEntityType" className="block text-sm font-medium mb-2">Business entity type</label>
            <select
              id="taxEntityType"
              value={formData.taxEntityType}
              onChange={(e) => setFormData((prev) => ({ ...prev, taxEntityType: e.target.value }))}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="">Select later</option>
              {taxEntityTypes.map((entityType) => <option key={entityType.value} value={entityType.value}>{entityType.label}</option>)}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">Choose sole proprietor or a company type. This sets up your Books tax settings and can be changed later.</p>
          </div>
        )}
        <div>
          <label htmlFor="buyerTin" className="block text-sm font-medium mb-2">TIN, BRN or NIN (optional)</label>
          <Input
            id="buyerTin"
            value={formData.buyerTin}
            onChange={(e) => setFormData((prev) => ({ ...prev, buyerTin: e.target.value }))}
            placeholder="Leave blank for personal purchases"
          />
          <p className="mt-1 text-xs text-muted-foreground">You can add or change these later in your profile.</p>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-2">First Name *</label>
          <Input
            value={formData.firstName}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, firstName: e.target.value }))
            }
            className={errors.firstName ? "border-red-500" : ""}
          />
          {errors.firstName && (
            <p className="text-red-500 text-sm mt-1">{errors.firstName}</p>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium mb-2">Last Name *</label>
          <Input
            value={formData.lastName}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, lastName: e.target.value }))
            }
            className={errors.lastName ? "border-red-500" : ""}
          />
          {errors.lastName && (
            <p className="text-red-500 text-sm mt-1">{errors.lastName}</p>
          )}
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium mb-2">
          Email Address *
        </label>
        <Input
          type="email"
          value={formData.email}
          readOnly={isGoogleSignup}
          onChange={(e) =>
            setFormData((prev) => ({ ...prev, email: e.target.value }))
          }
          className={`${errors.email ? "border-red-500" : ""} ${isGoogleSignup ? "bg-muted" : ""}`}
        />
        {errors.email && (
          <p className="text-red-500 text-sm mt-1">{errors.email}</p>
        )}
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-2">
            Phone Number *
          </label>
          <Input
            value={formData.phone}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, phone: e.target.value }))
            }
            className={errors.phone ? "border-red-500" : ""}
          />
          {errors.phone && (
            <p className="text-red-500 text-sm mt-1">{errors.phone}</p>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium mb-2">
            Date of Birth
          </label>
          <Input
            type="date"
            value={formData.dateOfBirth}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, dateOfBirth: e.target.value }))
            }
          />
        </div>
      </div>

      {!isGoogleSignup && (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-2">Password *</label>
          <div className="relative">
            <Input
              type={showPassword ? "text" : "password"}
              value={formData.password}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, password: e.target.value }))
              }
              className={errors.password ? "border-red-500" : ""}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
          {errors.password && (
            <p className="text-red-500 text-sm mt-1">{errors.password}</p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium mb-2">
            Confirm Password *
          </label>
          <div className="relative">
            <Input
              type={showConfirmPassword ? "text" : "password"}
              value={formData.confirmPassword}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  confirmPassword: e.target.value,
                }))
              }
              className={errors.confirmPassword ? "border-red-500" : ""}
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {showConfirmPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
          {errors.confirmPassword && (
            <p className="text-red-500 text-sm mt-1">
              {errors.confirmPassword}
            </p>
          )}
        </div>
        </div>
      )}

      {/* Address Section */}
      <div className="border-t pt-6">
        <h3 className="text-lg font-semibold text-sheraton-navy mb-4">
          Address Information
        </h3>
        <div className="space-y-4">
          <Input
            placeholder="Street Address"
            value={formData.address}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, address: e.target.value }))
            }
          />
          <div className="grid md:grid-cols-3 gap-4">
            <Input
              placeholder="City"
              value={formData.city}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, city: e.target.value }))
              }
            />
            <Input
              placeholder="State/Province"
              value={formData.state}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, state: e.target.value }))
              }
            />
            <Input
              placeholder="ZIP/Postal Code"
              value={formData.zipCode}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, zipCode: e.target.value }))
              }
            />
          </div>
          <Input
            placeholder="Country"
            value={formData.country}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, country: e.target.value }))
            }
          />
        </div>
      </div>
    </div>
  );

  const renderPreferences = () => (
    <div className="space-y-6">
      <div className="text-center mb-8">
        <h2 className="text-2xl font-bold text-sheraton-navy mb-2">
          Personalize Your Experience
        </h2>
        <p className="text-muted-foreground">
          Help us tailor your stay to your preferences
        </p>
      </div>

      {/* Room Preferences */}
      <div className="bg-sheraton-cream rounded-lg p-6">
        <h3 className="text-lg font-semibold text-sheraton-navy mb-4">
          Room Preferences
        </h3>
        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-2">Bed Type</label>
            <select
              className="w-full px-3 py-2 border rounded-md"
              value={formData.roomPreferences.bedType}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  roomPreferences: {
                    ...prev.roomPreferences,
                    bedType: e.target.value,
                  },
                }))
              }
            >
              <option value="">Select preference</option>
              <option value="king">King Bed</option>
              <option value="queen">Queen Bed</option>
              <option value="twin">Twin Beds</option>
              <option value="suite">Suite</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">
              Floor Preference
            </label>
            <select
              className="w-full px-3 py-2 border rounded-md"
              value={formData.roomPreferences.floor}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  roomPreferences: {
                    ...prev.roomPreferences,
                    floor: e.target.value,
                  },
                }))
              }
            >
              <option value="">No preference</option>
              <option value="high">High Floor</option>
              <option value="low">Low Floor</option>
              <option value="penthouse">Penthouse Level</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">
              View Preference
            </label>
            <select
              className="w-full px-3 py-2 border rounded-md"
              value={formData.roomPreferences.view}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  roomPreferences: {
                    ...prev.roomPreferences,
                    view: e.target.value,
                  },
                }))
              }
            >
              <option value="">No preference</option>
              <option value="city">City View</option>
              <option value="ocean">Ocean View</option>
              <option value="garden">Garden View</option>
              <option value="pool">Pool View</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">
              Smoking Preference
            </label>
            <select
              className="w-full px-3 py-2 border rounded-md"
              value={formData.roomPreferences.smokingPreference}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  roomPreferences: {
                    ...prev.roomPreferences,
                    smokingPreference: e.target.value,
                  },
                }))
              }
            >
              <option value="non-smoking">Non-Smoking</option>
              <option value="smoking">Smoking</option>
            </select>
          </div>
        </div>
      </div>

      {/* Dietary Preferences */}
      <div>
        <label className="block text-sm font-medium mb-2">
          Dietary Restrictions or Allergies
        </label>
        <Textarea
          placeholder="Please specify any dietary restrictions, allergies, or special dietary needs..."
          value={formData.dietaryRestrictions}
          onChange={(e) =>
            setFormData((prev) => ({
              ...prev,
              dietaryRestrictions: e.target.value,
            }))
          }
        />
      </div>

      {/* Interests */}
      <div>
        <label className="block text-sm font-medium mb-4">
          Interests & Activities
        </label>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
          {interestOptions.map((interest) => (
            <button
              key={interest}
              onClick={() => handleInterestToggle(interest)}
              className={`p-2 text-sm rounded-lg border transition-colors ${
                formData.interests.includes(interest)
                  ? "bg-sheraton-gold text-sheraton-navy border-sheraton-gold"
                  : "bg-card text-foreground border-border hover:border-sheraton-gold"
              }`}
            >
              {interest}
            </button>
          ))}
        </div>
      </div>

      {/* Special Requests */}
      <div>
        <label className="block text-sm font-medium mb-2">
          Special Requests
        </label>
        <Textarea
          placeholder="Any special requests or preferences for your stay..."
          value={formData.specialRequests}
          onChange={(e) =>
            setFormData((prev) => ({
              ...prev,
              specialRequests: e.target.value,
            }))
          }
        />
      </div>

      {/* Communication Preferences */}
      <div className="bg-muted/50 rounded-lg p-6">
        <h3 className="text-lg font-semibold text-sheraton-navy mb-4">
          Communication Preferences
        </h3>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="font-medium">Email Notifications</span>
              <p className="text-sm text-muted-foreground">
                Booking confirmations and updates
              </p>
            </div>
            <Switch
              checked={formData.emailNotifications}
              onCheckedChange={(checked) =>
                setFormData((prev) => ({
                  ...prev,
                  emailNotifications: checked,
                }))
              }
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <span className="font-medium">SMS Notifications</span>
              <p className="text-sm text-muted-foreground">
                Important alerts and reminders
              </p>
            </div>
            <Switch
              checked={formData.smsNotifications}
              onCheckedChange={(checked) =>
                setFormData((prev) => ({ ...prev, smsNotifications: checked }))
              }
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <span className="font-medium">Marketing Emails</span>
              <p className="text-sm text-muted-foreground">
                Special offers and promotions
              </p>
            </div>
            <Switch
              checked={formData.marketingEmails}
              onCheckedChange={(checked) =>
                setFormData((prev) => ({ ...prev, marketingEmails: checked }))
              }
            />
          </div>
          <p className="text-sm text-muted-foreground">
            Hotel rewards are managed separately by each property. You can choose to enroll in available hotel programs from your profile.
          </p>
          <div className="space-y-2 pt-2">
            <label htmlFor="referralCode" className="font-medium">Referral code (optional)</label>
            <Input
              id="referralCode"
              autoComplete="off"
              value={formData.referralCode}
              onChange={(event) => setFormData((prev) => ({ ...prev, referralCode: event.target.value.toUpperCase() }))}
              placeholder="Enter a referral code"
              maxLength={32}
            />
            <p className="text-sm text-muted-foreground">A qualified referral earns points after the new member completes an eligible milestone.</p>
          </div>
        </div>
      </div>
    </div>
  );

  const renderVerification = () => (
    <div className="space-y-6 text-center">
      <div className="mb-8">
        <h2 className="text-2xl font-bold text-sheraton-navy mb-2">
          {isGoogleSignup ? "Email Verified" : "Verify Your Account"}
        </h2>
        <p className="text-muted-foreground">
          {isGoogleSignup
            ? `Google verified ${formData.email}. Complete registration to continue.`
            : `We've sent a verification code to ${formData.email}`}
        </p>
      </div>

      {!isGoogleSignup && (
        <div className="bg-sheraton-cream rounded-lg p-6">
          <h3 className="text-lg font-semibold text-sheraton-navy mb-4">
            Enter Verification Code
          </h3>
          <div className="flex justify-center space-x-2 mb-4">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Input
                key={i}
                type="text"
                maxLength={1}
                className="w-12 h-12 text-center text-lg font-bold"
              />
            ))}
          </div>
          <Button variant="outline" className="mt-4">
            Resend Code
          </Button>
        </div>
      )}

      {signupError && (
        <div className="flex items-start space-x-3 rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950/40">
          <AlertCircle className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
          <div className="text-left">
            <p className="font-medium text-red-800 dark:text-red-200">Registration Failed</p>
            <p className="text-sm text-red-700 dark:text-red-300">{signupError}</p>
          </div>
        </div>
      )}

      {!isGoogleSignup && (
        <div className="text-sm text-muted-foreground">
          <p>Didn't receive the code? Check your spam folder or</p>
          <button className="text-sheraton-navy underline hover:no-underline">
            use a different email address
          </button>
        </div>
      )}

      <div className="space-y-2 text-left">
        <label className="flex items-start gap-3 text-sm text-muted-foreground">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-sheraton-navy"
            checked={Boolean(formData.termsAcceptedAt)}
            onChange={(e) => {
              const checked = e.target.checked;
              setFormData((prev) => ({
                ...prev,
                termsAcceptedAt: checked ? new Date().toISOString() : null,
              }));
              if (checked) setErrors((prev) => ({ ...prev, termsAcceptedAt: "" }));
            }}
          />
          <span>
            I agree to the{" "}
            <LegalLink to={legalPaths.terms} className="text-sheraton-navy underline hover:no-underline">
              Terms of Service
            </LegalLink>{" "}
            and the{" "}
            <LegalLink to={legalPaths.privacy} className="text-sheraton-navy underline hover:no-underline">
              Privacy Policy
            </LegalLink>
            .
          </span>
        </label>
        {errors.termsAcceptedAt && (
          <p className="text-sm text-red-600 dark:text-red-300">{errors.termsAcceptedAt}</p>
        )}
      </div>
    </div>
  );

  const renderComplete = () => (
    <div className="space-y-6 text-center">
      <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-green-100 dark:bg-green-950/50">
        <CheckCircle className="h-10 w-10 text-green-600 dark:text-green-400" />
      </div>

      <div className="mb-8">
        <h2 className="text-2xl font-bold text-sheraton-navy mb-2">
          Welcome to Sheraton Special!
        </h2>
        <p className="text-muted-foreground">
          Your account has been created successfully
        </p>
      </div>

      <div className="space-y-3">
        <Link to="/profile">
          <Button className="w-full bg-sheraton-gold hover:bg-sheraton-gold/90 text-sheraton-navy">
            View My Profile
          </Button>
        </Link>
        <Link to="/book">
          <Button variant="outline" className="w-full">
            Book Your First Stay
          </Button>
        </Link>
      </div>
    </div>
  );

  const renderStepIndicator = () => (
    <div className="mb-8">
      <div className="grid w-full min-w-0 grid-cols-6 items-start gap-x-1 gap-y-4 lg:flex lg:items-center lg:justify-between lg:gap-1 lg:min-w-[620px]">
        {[
          { id: "role", label: "Account Type", icon: Shield },
          { id: "info", label: "Account Info", icon: User },
          { id: "preferences", label: "Preferences", icon: Settings },
          { id: "verification", label: "Verification", icon: Shield },
          { id: "complete", label: "Complete", icon: CheckCircle },
        ].map((stepItem, index) => {
          const isActive = step === stepItem.id;
          const isCompleted =
            (step === "info" && stepItem.id === "role") ||
            (step === "preferences" && ["role", "info"].includes(stepItem.id)) ||
            (step === "verification" &&
              ["role", "info", "preferences"].includes(stepItem.id)) ||
            (step === "complete" &&
              ["role", "info", "preferences", "verification"].includes(stepItem.id));

          return (
            <Fragment key={stepItem.id}>
              <div
                className="relative flex min-w-0 flex-col items-center gap-1 text-center lg:flex-none lg:flex-row lg:gap-1 lg:text-left"
                style={{
                  gridColumn:
                    index === 3 ? "2 / span 2" : index === 4 ? "4 / span 2" : "span 2",
                }}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full lg:h-10 lg:w-10 ${
                    isCompleted
                      ? "bg-green-500 text-white"
                      : isActive
                        ? "bg-sheraton-gold text-sheraton-navy"
                        : "bg-muted text-muted-foreground"
                  }`}
                >
                  <stepItem.icon className="h-5 w-5" />
                </div>
                {[0, 1, 3].includes(index) && (
                  <span
                    aria-hidden="true"
                    className={`absolute left-[calc(100%-1rem)] top-4 h-0.5 w-8 lg:hidden ${
                      isCompleted ? "bg-green-500" : "bg-border"
                    }`}
                  />
                )}
                <span
                  className={`max-w-full break-words text-sm leading-tight font-medium lg:whitespace-nowrap lg:text-xs ${
                    isActive ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  {stepItem.label}
                </span>
              </div>
              {index < 4 && (
                <div
                  className={`hidden h-0.5 w-4 shrink-0 lg:block ${
                    isCompleted ? "bg-green-500" : "bg-border"
                  }`}
                />
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-sheraton-cream">
      <div className="container mx-auto px-4 py-8">
        <div className="max-w-2xl mx-auto">
          {step !== "complete" && renderStepIndicator()}

          <div className="rounded-xl bg-card p-8 text-card-foreground shadow-lg">
            {step === "role" && renderRoleSelection()}
            {step === "info" && renderPersonalInfo()}
            {step === "preferences" && renderPreferences()}
            {step === "verification" && renderVerification()}
            {step === "complete" && renderComplete()}

            {step !== "complete" && (
              <div className="flex space-x-4 mt-8">
                {step !== "role" && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      switch (step) {
                        case "info":
                          setStep("role");
                          break;
                        case "preferences":
                          setStep("info");
                          break;
                        case "verification":
                          setStep("preferences");
                          break;
                      }
                    }}
                    className="flex-1"
                    disabled={isLoading}
                  >
                    Back
                  </Button>
                )}
                <Button
                  onClick={handleNext}
                  className="flex-1 bg-sheraton-gold hover:bg-sheraton-gold/90 text-sheraton-navy"
                  disabled={isLoading}
                >
                  {isLoading
                    ? "Creating Account..."
                    : step === "verification"
                      ? "Complete Registration"
                      : "Continue"}
                </Button>
              </div>
            )}
          </div>

          {step === "role" && (
            <div className="text-center mt-6">
              <p className="text-muted-foreground">
                Already have an account?{" "}
                <Link
                  to={returnTo === "/profile" ? "/login" : `/login?returnTo=${encodeURIComponent(returnTo)}`}
                  className="text-sheraton-navy underline hover:no-underline"
                >
                  Sign in here
                </Link>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default RegisterPage;
