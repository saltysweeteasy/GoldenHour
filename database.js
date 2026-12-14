(function () {
  const config = window.GOLDENPLACE_CONFIG;
  const authStorageKey = "goldenplace_admin_session_v1";
  let authSession = loadAuthSession();

  function loadAuthSession() {
    try {
      const savedSession = sessionStorage.getItem(authStorageKey);
      if (!savedSession) return null;
      const session = JSON.parse(savedSession);
      if (
        typeof session.idToken === "string" &&
        typeof session.refreshToken === "string" &&
        typeof session.localId === "string" &&
        typeof session.expiresAt === "number" &&
        session.localId === config.adminUid
      ) {
        return session;
      }
      sessionStorage.removeItem(authStorageKey);
    } catch (error) {
      console.warn("Could not restore the slide manager sign-in session:", error);
    }
    return null;
  }

  function saveAuthSession(session) {
    authSession = session;
    try {
      sessionStorage.setItem(authStorageKey, JSON.stringify(session));
    } catch (error) {
      console.warn("Could not persist the slide manager sign-in session:", error);
    }
  }

  function clearAuthSession() {
    authSession = null;
    try {
      sessionStorage.removeItem(authStorageKey);
    } catch (error) {
      console.warn("Could not clear the slide manager sign-in session:", error);
    }
  }

  function getCurrentUser() {
    return authSession
      ? { uid: authSession.localId, email: authSession.email }
      : null;
  }

  function getUrl(path, idToken) {
    const baseUrl = config.databaseUrl.replace(/\/+$/, "");
    const pathSuffix = path ? `/${path.replace(/^\/+|\/+$/g, "")}` : "";
    const url = new URL(`${baseUrl}${pathSuffix}.json`);
    if (idToken) url.searchParams.set("auth", idToken);
    return url.toString();
  }

  function getAuthErrorMessage(code) {
    const messages = {
      EMAIL_NOT_FOUND: "No account was found for that email address.",
      INVALID_PASSWORD: "The email or password is incorrect.",
      INVALID_LOGIN_CREDENTIALS: "The email or password is incorrect.",
      USER_DISABLED: "This account has been disabled.",
      TOO_MANY_ATTEMPTS_TRY_LATER: "Too many sign-in attempts. Try again later.",
      OPERATION_NOT_ALLOWED: "Email/password sign-in is not enabled for this Firebase project.",
      API_KEY_INVALID: "The Firebase Web API key is invalid."
    };
    return messages[code] || `Firebase Authentication failed: ${code || "unknown error"}.`;
  }

  async function sendAuthRequest(endpoint, body, contentType) {
    const response = await fetch(
      `${endpoint}?key=${encodeURIComponent(config.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": contentType },
        body
      }
    );
    const responseText = await response.text();
    const data = responseText ? JSON.parse(responseText) : null;
    if (!response.ok) {
      const errorCode = data && data.error && data.error.message;
      throw new Error(getAuthErrorMessage(errorCode));
    }
    return data;
  }

  function applyAuthResponse(data, previousSession) {
    if (
      typeof data.id_token !== "string" ||
      typeof data.refresh_token !== "string" ||
      typeof data.localId !== "string" ||
      !Number.isFinite(Number(data.expiresIn))
    ) {
      throw new Error("Firebase Authentication returned an incomplete sign-in response.");
    }

    const session = {
      idToken: data.id_token,
      refreshToken: data.refresh_token,
      localId: data.localId,
      email: data.email || (previousSession && previousSession.email) || "",
      expiresAt: Date.now() + Number(data.expiresIn) * 1000
    };
    if (session.localId !== config.adminUid) {
      clearAuthSession();
      throw new Error("This account is not authorized to manage slides.");
    }
    saveAuthSession(session);
    return session;
  }

  async function signIn(email, password) {
    const data = await sendAuthRequest(
      "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword",
      JSON.stringify({ email, password, returnSecureToken: true }),
      "application/json"
    );
    const session = applyAuthResponse({
      id_token: data.idToken,
      refresh_token: data.refreshToken,
      localId: data.localId,
      email: data.email,
      expiresIn: data.expiresIn
    }, null);
    return { uid: session.localId, email: session.email };
  }

  async function refreshAuthSession() {
    if (!authSession || !authSession.refreshToken) {
      clearAuthSession();
      throw new Error("Your sign-in session expired. Please sign in again.");
    }

    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: authSession.refreshToken
      }).toString();
      const data = await sendAuthRequest(
        "https://securetoken.googleapis.com/v1/token",
        body,
        "application/x-www-form-urlencoded"
      );
      return applyAuthResponse({
        id_token: data.id_token,
        refresh_token: data.refresh_token,
        localId: data.user_id,
        expiresIn: data.expires_in
      }, authSession);
    } catch (error) {
      clearAuthSession();
      throw error;
    }
  }

  async function getValidAuthSession() {
    if (!authSession) {
      throw new Error("Please sign in with the authorized admin account.");
    }
    if (authSession.localId !== config.adminUid) {
      clearAuthSession();
      throw new Error("This account is not authorized to manage slides.");
    }
    if (authSession.expiresAt <= Date.now() + 60000) {
      await refreshAuthSession();
    }
    return authSession;
  }

  async function restoreSession() {
    if (!authSession) return null;
    try {
      await getValidAuthSession();
      return getCurrentUser();
    } catch (error) {
      clearAuthSession();
      throw error;
    }
  }

  function signOut() {
    clearAuthSession();
  }

  async function request(path, options, requiresAuth) {
    const requestOptions = options || {};
    let session = null;
    if (requiresAuth || authSession) {
      session = await getValidAuthSession();
    }

    const sendRequest = () => fetch(getUrl(path, session && session.idToken), requestOptions);
    let response = await sendRequest();
    if (response.status === 401 && session) {
      await refreshAuthSession();
      session = authSession;
      response = await sendRequest();
    }

    if (!response.ok) {
      const details = await response.text();
      if (response.status === 401 || response.status === 403) {
        throw new Error("Permission denied. Check that the deployed Realtime Database rules authorize this admin account.");
      }
      throw new Error(`Realtime Database request failed (${response.status}): ${details || response.statusText}`);
    }

    const responseText = await response.text();
    return responseText ? JSON.parse(responseText) : null;
  }

  function listSlides() {
    return request(config.slidesPath).then((data) => {
      if (data === null) return [];
      if (!Array.isArray(data) && (typeof data !== "object" || data === null)) {
        throw new Error("The database slides path must contain slide records.");
      }

      const entries = Array.isArray(data)
        ? data.map((slide, index) => [String(index), slide])
        : Object.entries(data);

      return entries.map(([key, value], index) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw new Error(`Invalid slide record at "${key}".`);
        }
        if (
          typeof value.title !== "string" ||
          typeof value.description !== "string" ||
          typeof value.date !== "string" ||
          typeof value.image !== "string" ||
          (value.fullDescription !== undefined && typeof value.fullDescription !== "string") ||
          (value.galleryImages !== undefined &&
            (!Array.isArray(value.galleryImages) ||
              !value.galleryImages.every((image) => typeof image === "string")))
        ) {
          throw new Error(`Slide record "${key}" has invalid slide details or image URLs.`);
        }

        return {
          id: typeof value.id === "string" ? value.id : key,
          title: value.title,
          description: value.description,
          fullDescription: value.fullDescription || "",
          galleryImages: value.galleryImages || [],
          date: value.date,
          image: value.image,
          order: Number.isFinite(value.order) ? value.order : index
        };
      }).sort((a, b) => a.order - b.order);
    });
  }

  function saveSlide(slide) {
    return request(`${config.slidesPath}/${encodeURIComponent(slide.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(slide)
    }, true);
  }

  function saveSlideOrder(slideOrders) {
    const updates = {};
    slideOrders.forEach(({ id, order }) => {
      updates[id] = { order };
    });
    return request(config.slidesPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates)
    }, true);
  }

  function deleteSlide(id) {
    return request(`${config.slidesPath}/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }, true);
  }

  function getAudioSettings() {
    return request(config.audioPath).then((settings) => {
      if (settings === null) return null;
      if (
        typeof settings !== "object" ||
        typeof settings.songTitle !== "string" ||
        typeof settings.songUrl !== "string"
      ) {
        throw new Error("Firebase audio settings must contain string songTitle and songUrl values.");
      }
      return { songTitle: settings.songTitle, songUrl: settings.songUrl };
    });
  }

  function saveAudioSettings(settings) {
    return request(config.audioPath, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings)
    });
  }

  window.GoldenplaceDatabase = Object.freeze({
    listSlides,
    saveSlide,
    saveSlideOrder,
    deleteSlide,
    getAudioSettings,
    saveAudioSettings,
    signIn,
    signOut,
    getCurrentUser,
    restoreSession
  });
})();
