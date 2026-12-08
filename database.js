(function () {
  const config = window.GOLDENPLACE_CONFIG;

  function getUrl(path) {
    const baseUrl = config.databaseUrl.replace(/\/+$/, "");
    const pathSuffix = path ? `/${path.replace(/^\/+|\/+$/g, "")}` : "";
    return `${baseUrl}${pathSuffix}.json`;
  }

  async function request(path, options) {
    const response = await fetch(getUrl(path), options);
    if (!response.ok) {
      const details = await response.text();
      if (response.status === 401 || response.status === 403) {
        throw new Error("Permission denied. Publish database.rules.json under Firebase Console > Realtime Database > Rules, then retry.");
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
    });
  }

  function deleteSlide(id) {
    return request(`${config.slidesPath}/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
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
    deleteSlide,
    getAudioSettings,
    saveAudioSettings
  });
})();
