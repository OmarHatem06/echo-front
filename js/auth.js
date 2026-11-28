/*
 * Echo Chat - authentication
 *
 * Handles:
 * - Login / signup / email OTP confirmation
 * - Storing the access token in localStorage
 * - Sending the raw token in the Authorization header (no "Bearer ")
 * - Redirecting unauthenticated visitors to login.html
 */

(function () {
  "use strict";

  const cfg = window.CHAT_CONFIG;
  const KEYS = cfg.STORAGE;

  /* ------------------------------------------------------------------ */
  /* Storage helpers                                                    */
  /* ------------------------------------------------------------------ */

  function readJSON(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn("Could not save to localStorage:", error);
    }
  }

  /*
   * The token is captured once per page load. localStorage is shared by
   * every tab of the same browser, so re-reading it on each call would let
   * a login in another tab silently switch this tab's identity — which made
   * the sidebar load the wrong user's conversation list.
   */
  let sessionToken = null;

  function getToken() {
    if (sessionToken === null) {
      sessionToken = localStorage.getItem(KEYS.ACCESS_TOKEN) || "";
    }
    return sessionToken;
  }

  function setToken(token) {
    sessionToken = token || "";
    localStorage.setItem(KEYS.ACCESS_TOKEN, token);
  }

  function clearToken() {
    sessionToken = "";
    localStorage.removeItem(KEYS.ACCESS_TOKEN);
    localStorage.removeItem(KEYS.PROFILE);
  }

  function getStoredProfile() {
    return readJSON(KEYS.PROFILE, null);
  }

  function saveProfile(profile) {
    writeJSON(KEYS.PROFILE, profile);
  }

  function getKnownUsers() {
    const users = readJSON(KEYS.KNOWN_USERS, {});
    return users && typeof users === "object" ? users : {};
  }

  function profilePicFrom(user) {
    if (!user || typeof user !== "object") return "";
    const value = user.ProfilePic || user.profilePic;
    return typeof value === "string" && value.trim() ? value.trim() : "";
  }

  function rememberUser(user) {
    if (!user || !user.id) return;
    const users = getKnownUsers();
    users[String(user.id)] = {
      id: String(user.id),
      username: user.username || "",
      email: user.email || "",
      phoneNumber: user.phoneNumber || "",
      profilePic: profilePicFrom(user)
    };
    writeJSON(KEYS.KNOWN_USERS, users);
  }

  /* ------------------------------------------------------------------ */
  /* JWT helpers                                                        */
  /* ------------------------------------------------------------------ */

  function decodeJwt(token) {
    try {
      const parts = String(token).split(".");
      if (parts.length < 2) return null;

      const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, function (char) {
        return char.charCodeAt(0);
      });
      const json = new TextDecoder().decode(bytes);
      return JSON.parse(json);
    } catch (error) {
      return null;
    }
  }

  function isTokenExpired(token) {
    const payload = decodeJwt(token);
    if (!payload) return true;
    if (!payload.exp) return false;
    return payload.exp * 1000 <= Date.now() + 5000;
  }

  function getCurrentUser() {
    const token = getToken();
    const payload = decodeJwt(token);
    const id = payload && payload.sub ? String(payload.sub) : "";
    const profile = getStoredProfile();
    const known = id ? getKnownUsers()[id] || {} : {};
    const profileMatches = profile && String(profile.id) === id;
    const email = known.email || (profileMatches ? profile.email : "") || "";
    const username =
      known.username ||
      (profileMatches ? profile.username : "") ||
      (email ? email.split("@")[0] : "") ||
      "You";
    const phoneNumber =
      (profileMatches ? profile.phoneNumber : "") || known.phoneNumber || "";
    const profilePic =
      (profileMatches ? profilePicFrom(profile) : "") || profilePicFrom(known);

    return {
      id: id,
      username: username,
      email: email,
      phoneNumber: phoneNumber,
      profilePic: profilePic
    };
  }

  function saveSession(token, email) {
    setToken(token);
    const payload = decodeJwt(token);
    const id = payload && payload.sub ? String(payload.sub) : "";
    const known = id ? getKnownUsers()[id] || {} : {};
    const finalEmail = known.email || email || "";
    const username =
      known.username ||
      (finalEmail ? finalEmail.split("@")[0] : "") ||
      "You";
    const phoneNumber = known.phoneNumber || "";
    const profilePic = profilePicFrom(known);

    saveProfile({
      id: id,
      username: username,
      email: finalEmail,
      phoneNumber: phoneNumber,
      profilePic: profilePic
    });

    return {
      id: id,
      username: username,
      email: finalEmail,
      phoneNumber: phoneNumber,
      profilePic: profilePic
    };
  }

  /* Replaces the locally cached copy of the signed-in user after GET/PATCH
   * /user/me or a successful profile-picture upload. */
  function saveCurrentProfile(profile) {
    if (!profile || typeof profile !== "object") return getCurrentUser();

    const current = getCurrentUser();
    const merged = {
      id: current.id || String(profile.id || ""),
      username: profile.username || current.username,
      email: profile.email || current.email,
      phoneNumber:
        profile.phoneNumber !== undefined
          ? String(profile.phoneNumber)
          : current.phoneNumber || "",
      profilePic: profilePicFrom(profile) || current.profilePic || ""
    };

    saveProfile(merged);
    rememberUser(merged);
    return merged;
  }

  /* ------------------------------------------------------------------ */
  /* HTTP helpers                                                       */
  /* ------------------------------------------------------------------ */

  async function apiFetch(path, options) {
    const opts = options || {};
    const method = opts.method || "GET";
    const auth = opts.auth !== false;
    const headers = Object.assign({}, opts.headers || {});
    const url = cfg.BACKEND_URL.replace(/\/+$/, "") + path;

    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    if (auth) {
      const token = getToken();
      if (!token) throw new Error("You are not logged in.");
      // The backend expects the raw JWT, NOT "Bearer <token>".
      headers.Authorization = token;
    }

    const controller =
      opts.timeoutMs && typeof AbortController === "function"
        ? new AbortController()
        : null;
    const timeout = controller
      ? window.setTimeout(function () {
          controller.abort();
        }, opts.timeoutMs)
      : 0;

    let response;
    try {
      response = await fetch(url, {
        method: method,
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller ? controller.signal : undefined
      });
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("The server did not respond in time.");
      }
      throw new Error(
        "Could not reach the server. Check that the backend is running and that CORS is enabled for this page."
      );
    } finally {
      if (timeout) window.clearTimeout(timeout);
    }

    const text = await response.text();
    let data = null;

    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = { message: text };
      }
    }

    if (!response.ok) {
      const message =
        (data && (data.message || data.error)) ||
        "Request failed with status " + response.status + ".";
      throw new Error(message);
    }

    return data;
  }

  /* ------------------------------------------------------------------ */
  /* Auth actions                                                       */
  /* ------------------------------------------------------------------ */

  async function login(email, password) {
    const data = await apiFetch(cfg.ENDPOINTS.LOGIN, {
      method: "POST",
      auth: false,
      body: { email: email, password: password }
    });

    // src/auth/auth.service.js returns: { message, AccessToken }
    if (!data || !data.AccessToken) {
      throw new Error("Login succeeded, but the response did not include AccessToken.");
    }

    saveSession(data.AccessToken, email);
    return data;
  }

  async function signup(values) {
    const data = await apiFetch(cfg.ENDPOINTS.SIGNUP, {
      method: "POST",
      auth: false,
      body: {
        username: values.username,
        // The current backend requires phoneNumber even though the brief
        // only mentions username, email and password.
        phoneNumber: values.phoneNumber,
        email: values.email,
        password: values.password
      }
    });

    const newUser = data && data.data ? data.data.newUser : null;
    if (newUser && newUser._id) {
      rememberUser({
        id: newUser._id,
        username: newUser.username,
        email: newUser.email
      });
    }

    return data;
  }

  async function confirmOTP(email, otp) {
    return apiFetch(cfg.ENDPOINTS.CONFIRM_OTP, {
      method: "POST",
      auth: false,
      body: { email: email, otp: otp }
    });
  }

  function handleSocketAuthFailure(message) {
    clearToken();
    if (window.ChatSocket) window.ChatSocket.disconnect();
    window.location.replace(
      "login.html?error=" + encodeURIComponent(message || "Your session expired. Please log in again.")
    );
  }

  function logout(redirect) {
    if (window.ChatSocket) window.ChatSocket.disconnect();
    clearToken();
    if (redirect !== false) {
      window.location.replace("login.html");
    }
  }

  function requireAuth() {
    const token = getToken();

    if (!token || isTokenExpired(token)) {
      clearToken();
      window.location.replace(
        "login.html?error=" + encodeURIComponent("Please log in to continue.")
      );
      return null;
    }

    const user = getCurrentUser();
    if (!user.id) {
      clearToken();
      window.location.replace(
        "login.html?error=" + encodeURIComponent("Your session is invalid. Please log in again.")
      );
      return null;
    }

    return user;
  }

  /* ------------------------------------------------------------------ */
  /* Small UI helpers used by login.html / signup.html                  */
  /* ------------------------------------------------------------------ */

  function setAlert(element, type, message) {
    if (!element) return;
    if (!message) {
      element.hidden = true;
      element.textContent = "";
      element.className = "form-alert";
      return;
    }
    element.hidden = false;
    element.className = "form-alert " + (type || "error");
    element.textContent = message;
  }

  function setLoading(button, loading, loadingText) {
    if (!button) return;

    if (loading) {
      if (!button.dataset.originalText) {
        button.dataset.originalText = button.textContent;
      }
      button.disabled = true;
      button.textContent = loadingText || "Please wait...";
    } else {
      button.disabled = false;
      button.textContent = button.dataset.originalText || button.textContent;
    }
  }

  function setupPasswordToggles() {
    const buttons = document.querySelectorAll("[data-toggle-password]");
    buttons.forEach(function (button) {
      button.addEventListener("click", function () {
        const input = document.getElementById(button.getAttribute("data-toggle-password"));
        if (!input) return;

        const show = input.type === "password";
        input.type = show ? "text" : "password";
        button.textContent = show ? "Hide" : "Show";
        button.setAttribute("aria-label", show ? "Hide password" : "Show password");
      });
    });
  }

  function showQueryAlert(element) {
    const params = new URLSearchParams(window.location.search);
    const error = params.get("error");
    const verified = params.get("verified");

    if (error) setAlert(element, "error", error);
    if (verified) setAlert(element, "success", "Email verified. You can log in now.");
  }

  /* ------------------------------------------------------------------ */
  /* Login page                                                         */
  /* ------------------------------------------------------------------ */

  function initLoginPage() {
    const form = document.getElementById("loginForm");
    if (!form) return;

    const emailInput = document.getElementById("loginEmail");
    const passwordInput = document.getElementById("loginPassword");
    const alertBox = document.getElementById("loginAlert");
    const submitButton = document.getElementById("loginSubmit");

    setupPasswordToggles();
    showQueryAlert(alertBox);

    form.addEventListener("submit", async function (event) {
      event.preventDefault();

      const email = emailInput.value.trim();
      const password = passwordInput.value;

      if (!email || !password) {
        setAlert(alertBox, "error", "Enter your email and password.");
        return;
      }

      setAlert(alertBox, "", "");
      setLoading(submitButton, true, "Logging in...");

      try {
        await login(email, password);
        window.location.replace("index.html");
      } catch (error) {
        setAlert(alertBox, "error", error.message || "Login failed.");
        setLoading(submitButton, false);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Signup page                                                        */
  /* ------------------------------------------------------------------ */

  function initSignupPage() {
    const form = document.getElementById("signupForm");
    if (!form) return;

    const usernameInput = document.getElementById("signupUsername");
    const phoneInput = document.getElementById("signupPhone");
    const emailInput = document.getElementById("signupEmail");
    const passwordInput = document.getElementById("signupPassword");
    const confirmInput = document.getElementById("signupConfirmPassword");
    const alertBox = document.getElementById("signupAlert");
    const submitButton = document.getElementById("signupSubmit");

    const otpStep = document.getElementById("otpStep");
    const otpForm = document.getElementById("otpForm");
    const otpInput = document.getElementById("otpInput");
    const otpAlert = document.getElementById("otpAlert");
    const otpEmail = document.getElementById("otpEmail");
    const otpSubmit = document.getElementById("otpSubmit");
    const signupCardHead = document.getElementById("signupCardHead");

    let pendingEmail = "";

    setupPasswordToggles();

    form.addEventListener("submit", async function (event) {
      event.preventDefault();

      const username = usernameInput.value.trim();
      const phoneNumber = phoneInput.value.trim();
      const email = emailInput.value.trim();
      const password = passwordInput.value;
      const confirmPassword = confirmInput.value;

      if (username.length < 3) {
        setAlert(alertBox, "error", "Username must be at least 3 characters.");
        return;
      }
      if (phoneNumber.length < 7) {
        setAlert(alertBox, "error", "Enter a valid phone number.");
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setAlert(alertBox, "error", "Enter a valid email address.");
        return;
      }
      if (password.length < 6 || password.length > 30) {
        setAlert(alertBox, "error", "Password must be between 6 and 30 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setAlert(alertBox, "error", "Passwords do not match.");
        return;
      }

      setAlert(alertBox, "", "");
      setLoading(submitButton, true, "Creating account...");

      try {
        await signup({
          username: username,
          phoneNumber: phoneNumber,
          email: email,
          password: password
        });

        pendingEmail = email;
        otpEmail.textContent = email;
        form.hidden = true;
        if (signupCardHead) signupCardHead.hidden = true;
        otpStep.hidden = false;
        otpInput.value = "";
        setAlert(otpAlert, "", "");
        otpInput.focus();
      } catch (error) {
        setAlert(alertBox, "error", error.message || "Signup failed.");
      } finally {
        setLoading(submitButton, false);
      }
    });

    otpForm.addEventListener("submit", async function (event) {
      event.preventDefault();

      const otp = otpInput.value.trim();
      if (!/^\d{4,8}$/.test(otp)) {
        setAlert(otpAlert, "error", "Enter the verification code from your email.");
        return;
      }

      setAlert(otpAlert, "", "");
      setLoading(otpSubmit, true, "Verifying...");

      try {
        await confirmOTP(pendingEmail, otp);
        setAlert(otpAlert, "success", "Email verified. Redirecting to login...");
        otpInput.disabled = true;
        window.setTimeout(function () {
          window.location.replace("login.html?verified=1");
        }, 1200);
      } catch (error) {
        setAlert(otpAlert, "error", error.message || "Verification failed.");
        setLoading(otpSubmit, false);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                         */
  /* ------------------------------------------------------------------ */

  window.Auth = {
    apiFetch: apiFetch,
    clearToken: clearToken,
    confirmOTP: confirmOTP,
    decodeJwt: decodeJwt,
    getCurrentUser: getCurrentUser,
    getToken: getToken,
    handleSocketAuthFailure: handleSocketAuthFailure,
    isTokenExpired: isTokenExpired,
    login: login,
    logout: logout,
    rememberUser: rememberUser,
    requireAuth: requireAuth,
    saveCurrentProfile: saveCurrentProfile,
    setAlert: setAlert,
    signup: signup
  };

  /* ------------------------------------------------------------------ */
  /* Boot                                                               */
  /* ------------------------------------------------------------------ */

  function boot() {
    const page = document.body.getAttribute("data-page");

    if (page === "login") initLoginPage();
    if (page === "signup") initSignupPage();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
