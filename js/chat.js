/*
 * Echo Chat - main chat interface
 *
 * Backend events used:
 *   loadMessage  -> { to }, ack { success, messages } or { message }
 *   sendMessage  -> { to, content }, ack { success, data } or { success:false, data }
 *   receiveMessage / recieveMessage -> { data: message }
 *   userOnlineStatus -> { userId, online }
 */

(function () {
  "use strict";

  const cfg = window.CHAT_CONFIG;
  const KEYS = cfg.STORAGE;

  const state = {
    user: null,
    contacts: [],
    activeContact: null,
    activeConversationId: "",
    activeGroupId: "",
    messages: [],
    seenKeys: new Set(),
    loadToken: 0,
    isSending: false,
    pendingFiles: [],   // attachments staged in the composer
    // True while the user's view is pinned to the bottom of the message
    // list. Images grow asynchronously when they load, so growth needs to
    // know whether following the bottom is wanted (own images always follow).
    pinnedToBottom: true,
    searchQuery: "",
    searchResults: [],
    modalResults: [],
    searchState: "idle", // idle | loading | done | error
    searchToken: 0,
    searchTimer: 0,
    lastConversationsFetch: 0,
    conversationsFetchInFlight: false,
    serverListLoaded: false,
    unreadCache: {},
    pollTimer: 0,
    lastRenderedDate: "",
    connectionState: "connecting",
    unsubscribers: [],
    // Presence can arrive before the sidebar knows a contact exists. Keep the
    // latest value here so it can be applied as soon as the contact appears.
    presence: {},

    // Group chat UI state.
    groupModalMode: "create",
    groupSelectedMembers: [],
    groupSearchResults: [],
    groupSearchTimer: 0,
    groupSearchToken: 0,
    groupSaving: false,
    groupSenderNames: {},
    groupNamesLoading: {},

    // My profile UI state.
    profileLoading: false,
    profileSaving: false,
    profilePicUploading: false,
    profileFormDirty: false,
    // A chosen photo is staged here and only sent to the server by Save.
    pendingProfilePicFile: null,
    pendingProfilePicUrl: "",

    // Same staging for the group-picture control in group settings.
    pendingGroupPicFile: null,
    pendingGroupPicUrl: ""
  };

  const els = {};

  /* ------------------------------------------------------------------ */
  /* General helpers                                                    */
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

  function shortId(id) {
    const value = String(id || "");
    return value.length > 6 ? value.slice(-6) : value;
  }

  function labelForId(id) {
    return "User " + shortId(id);
  }

  function knownUsername(id) {
    const users = readJSON(KEYS.KNOWN_USERS, {});
    const user = users && users[String(id)];
    return user && user.username ? String(user.username) : "";
  }

  /* The backend uses "ProfilePic" on user documents, while older cached
   * records may use the camelCase browser spelling. */
  function profilePicFrom(user) {
    if (!user || typeof user !== "object") return "";
    const value = user.ProfilePic || user.profilePic;
    return typeof value === "string" && value.trim() ? value.trim() : "";
  }

  function knownProfilePic(id) {
    const users = readJSON(KEYS.KNOWN_USERS, {});
    const user = users && users[String(id)];
    return profilePicFrom(user);
  }

  function rememberKnownUser(user) {
    if (window.Auth && window.Auth.rememberUser) {
      window.Auth.rememberUser(user);
    }
  }

  function initials(name) {
    const parts = String(name || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function avatarGradient(id) {
    const palettes = [
      ["#6d8cff", "#8b5cf6"],
      ["#22d3ee", "#3b82f6"],
      ["#34d399", "#0ea5e9"],
      ["#f472b6", "#8b5cf6"],
      ["#f59e0b", "#ef4444"],
      ["#a78bfa", "#6366f1"],
      ["#2dd4bf", "#14b8a6"],
      ["#fb7185", "#f97316"]
    ];

    const value = String(id || "0");
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
    }

    const palette = palettes[hash % palettes.length];
    return "linear-gradient(135deg, " + palette[0] + ", " + palette[1] + ")";
  }

  /* Fills an avatar with a profile photo when one is available, otherwise
   * with the usual initials + generated gradient. A broken image falls back
   * to initials instead of leaving an empty circle. */
  function paintAvatar(element, name, id, profilePic) {
    if (!element) return;
    element.textContent = "";

    if (profilePic) {
      element.classList.add("has-photo");
      const image = document.createElement("img");
      image.className = "avatar-image";
      image.src = String(profilePic);
      image.alt = name || "";
      image.loading = "lazy";
      image.onerror = function () {
        if (image.parentNode === element) image.remove();
        element.classList.remove("has-photo");
        element.textContent = initials(name);
        element.style.background = avatarGradient(id);
      };
      element.appendChild(image);
      return;
    }

    element.classList.remove("has-photo");
    element.style.background = avatarGradient(id);
    element.textContent = initials(name);
  }

  function createAvatar(name, id, sizeClass, online, profilePic) {
    const avatar = document.createElement("div");
    avatar.className = "avatar " + (sizeClass || "avatar-md");
    paintAvatar(avatar, name, id, profilePic);

    if (online !== undefined) {
      const dot = document.createElement("span");
      dot.className = "status-dot" + (online ? " online" : "");
      avatar.appendChild(dot);
    }

    return avatar;
  }

  function setAvatar(element, name, id, profilePic) {
    paintAvatar(element, name, id, profilePic);
  }

  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatListTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";

    const now = new Date();
    if (sameDay(date, now)) return formatTime(value);

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) return "Yesterday";

    const days = Math.abs(now - date) / 86400000;
    if (days < 7) {
      return date.toLocaleDateString([], { weekday: "short" });
    }

    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function sameDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function dateKey(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate();
  }

  function formatDateDivider(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";

    const now = new Date();
    if (sameDay(date, now)) return "Today";

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) return "Yesterday";

    return date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: date.getFullYear() === now.getFullYear() ? undefined : "numeric"
    });
  }

  function toIsoString(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return new Date().toISOString();
    return date.toISOString();
  }

  function idString(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object" && value._id) return String(value._id);
    if (typeof value === "object" && value.$oid) return String(value.$oid);
    return String(value);
  }

  /* Placeholders the backend stores as the content of media-only messages.
   * They are meant for the sidebar preview only — never render them as a
   * caption under the media. */
  const IMAGE_PLACEHOLDER = "📷 Photo";
  const VIDEO_PLACEHOLDER = "🎥 Video";

  /* The Message schema has no document field, so a PDF travels in the
   * message content as its upload URL (optionally after a caption line).
   * These helpers find those URLs and turn them into document cards. */
  const PDF_URL_RE = /https?:\/\/[^\s<>"']+?\.pdf(?:\?[^\s<>"']*)?/gi;

  function pdfFileName(url) {
    let name = "";
    try {
      name = decodeURIComponent(String(url).split("/").pop().split("?")[0]);
    } catch (error) {
      name = String(url).split("/").pop().split("?")[0];
    }
    // Upload names are prefixed with Date.now() + Math.random(); strip that
    // so the card shows the user's real file name.
    const cleaned = name.replace(/^[\d.]+/, "");
    return cleaned || name || "Document.pdf";
  }

  /* Sidebar previews show the stored content verbatim; replace PDF URLs
   * with a short label so a long upload path never floods the list. */
  function previewText(text) {
    if (!text) return "";
    return String(text).replace(PDF_URL_RE, function (url) {
      return "📄 " + pdfFileName(url);
    });
  }

  /* Older locally-stored attachments were double-prefixed with "/uploads/".
   * Normalize those legacy URLs; Cloudinary URLs pass through unchanged. */
  function attachmentUrl(url) {
    const raw = String(url || "");
    const marker = "/uploads/http://";
    const index = raw.indexOf(marker);
    return index === -1 ? raw : raw.slice(index + "/uploads/".length);
  }

  /* Socket payloads and stored messages use slightly different field names
   * (mimetype vs type), so both are accepted here. */
  function normalizeAttachments(value) {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    return list
      .filter(Boolean)
      .map(function (item) {
        if (typeof item === "string") {
          return { url: attachmentUrl(item), name: "", mimetype: "", size: 0 };
        }
        return {
          url: attachmentUrl(item.url || item.finalPath),
          name: String(item.name || ""),
          mimetype: String(item.mimetype || item.type || ""),
          size: Number(item.size) || 0
        };
      })
      .filter(function (item) {
        return item.url;
      });
  }

  function isPdfAttachment(file) {
    return /pdf/i.test(file.mimetype || "") || /\.pdf$/i.test(file.name || "");
  }

  function formatFileSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let amount = value;
    let index = 0;
    while (amount >= 1024 && index < units.length - 1) {
      amount /= 1024;
      index += 1;
    }
    return (index === 0 ? String(amount) : amount.toFixed(1)) + " " + units[index];
  }

  function attachmentLabel(file) {
    return (isPdfAttachment(file) ? "📄 " : "📎 ") + (file.name || "Attachment");
  }

  /* Reactions supported by the backend (Message.react enum, toggled via
   * POST /user/reactmsg/:messageId). */
  const REACTIONS = [
    { value: "LOVE", emoji: "❤️" },
    { value: "HAHA", emoji: "😂" },
    { value: "LIKE", emoji: "👍" },
    { value: "ANGRY", emoji: "😡" }
  ];

  /* Group reactions are stored as [{ reactedBy, emoji }], so several people
   * can react to one message. Keep the whole array and derive the picker's
   * active state from the current user's entry. */
  function normalizeReactions(value) {
    if (!Array.isArray(value)) return [];
    return value
      .filter(Boolean)
      .map(function (entry) {
        if (typeof entry === "string") {
          return { reactedBy: "", emoji: entry };
        }
        const emoji = entry.emoji || entry.value;
        if (!emoji) return null;
        return {
          reactedBy: idString(
            entry.reactedBy || entry.reacted_by || entry.userId || entry.user
          ),
          emoji: String(emoji)
        };
      })
      .filter(Boolean);
  }

  function myGroupReaction(message) {
    const reactions = message && message.reactions;
    if (!Array.isArray(reactions)) return "";
    const mine = reactions.find(function (entry) {
      return entry.reactedBy && entry.reactedBy === idString(state.user.id);
    });
    return mine ? mine.emoji : "";
  }

  function isReactionActive(message, value) {
    if (Array.isArray(message && message.reactions) && message.reactions.length) {
      return myGroupReaction(message) === value;
    }
    return Boolean(message && message.react === value);
  }

  /* The backend stores media as arrays (imgURL/videoURL), but older
   * messages may carry a single string. Normalize to an array of URLs. */
  function asUrlList(value) {
    if (!value) return [];
    if (Array.isArray(value)) {
      return value.filter(Boolean).map(String);
    }
    return [String(value)];
  }

  /* Group history is populated with sender usernames, but live group emits
   * only carry a plain senderId. Keep a per-group id -> username map so a
   * receiver can still label a live message without a backend change. */
  function getGroupSenderName(groupId, senderId) {
    if (!groupId || !senderId) return "";
    const names = state.groupSenderNames[groupId];
    return names && names[senderId] ? String(names[senderId]) : "";
  }

  function rememberGroupSenders(messages) {
    (messages || []).forEach(function (raw) {
      if (!raw) return;
      const groupId = idString(raw.groupId || raw.GroupId || "");
      const senderValue = raw.senderId || raw.sender;
      const senderId = idString(senderValue);
      let name = "";
      if (senderValue && typeof senderValue === "object" && senderValue.username) {
        name = String(senderValue.username);
      } else if (raw.senderName) {
        name = String(raw.senderName);
      }
      if (!groupId || !senderId || !name) return;

      if (!state.groupSenderNames[groupId]) state.groupSenderNames[groupId] = {};
      state.groupSenderNames[groupId][senderId] = name;
      rememberKnownUser({ id: senderId, username: name });
    });
  }

  async function hydrateGroupSenderNames(groupId) {
    if (!groupId) return;
    if (state.groupSenderNames[groupId]) return;
    if (state.groupNamesLoading[groupId]) {
      await state.groupNamesLoading[groupId];
      return;
    }

    const task = (async function () {
      try {
        const response = await window.ChatSocket.emitWithAck(
          cfg.SOCKET.EVENTS.LOAD_GROUP_MESSAGES,
          { groupId: groupId }
        );
        const messages =
          response && Array.isArray(response.data) ? response.data : [];
        rememberGroupSenders(messages);
      } catch (error) {
        // A missing name is not fatal; the bubble falls back to the group name.
      }
    })();

    state.groupNamesLoading[groupId] = task;
    try {
      await task;
    } finally {
      delete state.groupNamesLoading[groupId];
    }
  }

  function normalizeMessage(raw) {
    const source = raw || {};
    const createdAt = toIsoString(source.createdAt || source.created_at || source.timestamp);

    // loadGroupMessages now returns senderId populated with { _id, username }.
    // Live emits may still carry a plain ObjectId, so keep both shapes.
    const groupId = idString(source.groupId || source.GroupId || "");
    const senderValue = source.senderId || source.sender;
    const senderId = idString(senderValue);
    let senderName = "";
    if (senderValue && typeof senderValue === "object" && senderValue.username) {
      senderName = String(senderValue.username);
    } else if (source.senderName) {
      senderName = String(source.senderName);
    } else if (groupId) {
      senderName = getGroupSenderName(groupId, senderId);
    }
    if (!senderName && senderId) senderName = knownUsername(senderId);

    const receiverId = idString(source.receiverId || source.receiver || source.to);
    let content = String(source.content == null ? "" : source.content);
    // The backend stores the fields as "imgURL"/"videoURL"; be tolerant of
    // other spellings.
    const imgUrl = asUrlList(source.imgURL || source.imgUrl || source.imageURL || source.image);
    const videoUrl = asUrlList(source.videoURL || source.videoUrl || source.videos || source.video);
    const attachments = normalizeAttachments(source.attachments);

    if (
      (imgUrl.length || videoUrl.length) &&
      (content === IMAGE_PLACEHOLDER || content === VIDEO_PLACEHOLDER)
    ) {
      content = "";
    }

    const conversationId = idString(
      source.ConversationId || source.conversationId || source.conversation
    );
    const id = idString(source._id || source.id);

    // DMs store one emoji string; group messages store an array of
    // { reactedBy, emoji }. Keep both shapes available to the renderer.
    const reactions = normalizeReactions(source.react);
    let react = null;
    if (reactions.length) {
      const mine = reactions.find(function (entry) {
        return entry.reactedBy && entry.reactedBy === idString(state.user.id);
      });
      react = mine
        ? mine.emoji
        : reactions[reactions.length - 1].emoji || null;
    } else if (source.react && typeof source.react === "object") {
      react = source.react.emoji ? String(source.react.emoji) : null;
    } else if (source.react) {
      react = String(source.react);
    }

    return {
      id: id,
      senderId: senderId,
      senderName: senderName,
      receiverId: receiverId,
      groupId: groupId,
      content: content,
      imgUrl: imgUrl,
      videoUrl: videoUrl,
      attachments: attachments,
      react: react,
      reactions: reactions,
      conversationId: conversationId,
      createdAt: createdAt
    };
  }

  function messageKeys(message) {
    const keys = [];
    if (message.id) keys.push("id:" + message.id);
    keys.push(
      "msg:" +
        [
          message.senderId,
          message.receiverId,
          message.groupId,
          message.createdAt,
          message.content,
          message.imgUrl.join(","),
          message.videoUrl.join(","),
          message.attachments.map(function (file) {
            return file.url;
          }).join(",")
        ].join("|")
    );
    return keys;
  }

  function isDuplicate(message) {
    return messageKeys(message).some(function (key) {
      return state.seenKeys.has(key);
    });
  }

  function markSeen(message) {
    messageKeys(message).forEach(function (key) {
      state.seenKeys.add(key);
    });
  }

  function extractErrorMessage(response) {
    if (!response) return "No response from the server.";
    if (typeof response.message === "string" && response.message) return response.message;

    const data = response.data;
    if (typeof data === "string" && data) return data;
    if (data && data.message) return String(data.message);

    return "The message could not be sent.";
  }

  function toast(message, type) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.className = "toast show " + (type || "info");

    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () {
      els.toast.className = "toast " + (type || "info");
    }, 4200);
  }

  function setModalAlert(element, message, type) {
    if (!element) return;
    element.hidden = !message;
    element.textContent = message || "";
    element.className = "form-alert" + (type ? " " + type : "");
  }

  /* ------------------------------------------------------------------ */
  /* In-app confirmation dialog                                          */
  /* ------------------------------------------------------------------ */

  let confirmResolver = null;

  function syncModalOpenClass() {
    const anyOpen = Array.prototype.some.call(
      document.querySelectorAll(".modal-backdrop"),
      function (element) {
        return !element.hidden;
      }
    );
    document.body.classList.toggle("modal-open", anyOpen);
  }

  function askConfirm(options) {
    const opts = options || {};

    return new Promise(function (resolve) {
      if (!els.confirmModal) {
        resolve(window.confirm(opts.message || "Are you sure?"));
        return;
      }
      if (confirmResolver) confirmResolver(false);
      confirmResolver = resolve;

      if (els.confirmEyebrow) {
        els.confirmEyebrow.textContent = opts.eyebrow || "Confirm";
      }
      if (els.confirmTitle) {
        els.confirmTitle.textContent = opts.title || "Are you sure?";
      }
      if (els.confirmMessage) {
        els.confirmMessage.textContent = opts.message || "";
      }
      if (els.confirmOk) {
        els.confirmOk.textContent = opts.confirmLabel || "Confirm";
      }

      els.confirmModal.hidden = false;
      syncModalOpenClass();
      window.setTimeout(function () {
        if (els.confirmOk) els.confirmOk.focus();
      }, 30);
    });
  }

  function closeConfirm(result) {
    if (!els.confirmModal || els.confirmModal.hidden) return;

    els.confirmModal.hidden = true;
    syncModalOpenClass();
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(Boolean(result));
  }

  /* ------------------------------------------------------------------ */
  /* Contacts (stored locally because the backend has no list endpoint)  */
  /* ------------------------------------------------------------------ */

  function loadContacts() {
    const stored = readJSON(KEYS.CONTACTS, []);
    if (!Array.isArray(stored)) return [];

    return stored
      .filter(function (contact) {
        return contact && contact.id;
      })
      .map(function (contact) {
        const id = String(contact.id);
        return {
          id: id,
          username:
            typeof contact.username === "string" && contact.username.trim()
              ? contact.username.trim()
              : labelForId(id),
          lastMessage: typeof contact.lastMessage === "string" ? contact.lastMessage : "",
          lastMessageAt: contact.lastMessageAt || "",
          lastMessageBy: contact.lastMessageBy ? String(contact.lastMessageBy) : "",
          conversationId: contact.conversationId ? String(contact.conversationId) : "",
          isGroup: Boolean(contact.isGroup),
          members: Array.isArray(contact.members) ? contact.members.map(String) : [],
          profilePic: profilePicFrom(contact),
          online: false,
          unread: Number(contact.unread) || 0
        };
      });
  }

  function saveContacts() {
    const clean = state.contacts.map(function (contact) {
      return {
        id: contact.id,
        username: contact.username,
        lastMessage: contact.lastMessage,
        lastMessageAt: contact.lastMessageAt,
        lastMessageBy: contact.lastMessageBy,
        conversationId: contact.conversationId,
        isGroup: contact.isGroup,
        members: contact.members,
        profilePic: contact.profilePic || "",
        unread: contact.unread || 0
      };
    });
    writeJSON(KEYS.CONTACTS, clean);
  }

  function sortContacts() {
    state.contacts.sort(function (a, b) {
      const aTime = Date.parse(a.lastMessageAt) || 0;
      const bTime = Date.parse(b.lastMessageAt) || 0;
      if (aTime !== bTime) return bTime - aTime;
      return a.username.localeCompare(b.username);
    });
  }

  function findContact(id) {
    const value = String(id);
    return state.contacts.find(function (contact) {
      return contact.id === value;
    });
  }

  function upsertContact(values, allowCreate) {
    const id = String(values.id || "");
    if (!id || id === state.user.id) return null;

    let contact = findContact(id);

    if (!contact) {
      // The sidebar only lists conversations the backend returns
      // (GET /user/conversations), so creation is opt-in.
      if (allowCreate === false) return null;

      contact = {
        id: id,
        username: values.username || labelForId(id),
        lastMessage: "",
        lastMessageAt: "",
        lastMessageBy: "",
        conversationId: values.conversationId ? String(values.conversationId) : "",
        isGroup: Boolean(values.isGroup),
        members: Array.isArray(values.members) ? values.members.map(String) : [],
        // A search result may be opened before the server conversation list
        // knows about this user, so reuse the photo cached by the search.
        profilePic: values.profilePic || knownProfilePic(id),
        online: Object.prototype.hasOwnProperty.call(state.presence, id)
          ? state.presence[id]
          : false,
        unread: 0
      };
      state.contacts.push(contact);
    }

    if (
      values.username &&
      (values.overrideName ||
        !contact.username ||
        contact.username === labelForId(id) ||
        contact.username.indexOf("User ") === 0)
    ) {
      contact.username = values.username;
    }

    if (values.lastMessage !== undefined) contact.lastMessage = values.lastMessage;
    if (values.lastMessageAt !== undefined) contact.lastMessageAt = values.lastMessageAt;
    if (values.lastMessageBy !== undefined) contact.lastMessageBy = String(values.lastMessageBy);
    if (values.conversationId !== undefined) contact.conversationId = String(values.conversationId);
    if (values.isGroup !== undefined) contact.isGroup = Boolean(values.isGroup);
    if (values.members !== undefined) {
      contact.members = Array.isArray(values.members) ? values.members.map(String) : [];
    }
    // Socket "getconvo" payloads do not carry the photo, so only replace a
    // known picture when a populated API response actually supplies one.
    if (values.profilePic) contact.profilePic = String(values.profilePic);
    if (values.unread !== undefined) contact.unread = values.unread;
    if (Object.prototype.hasOwnProperty.call(state.presence, id)) {
      contact.online = state.presence[id];
    }

    saveContacts();
    return contact;
  }

  /* ------------------------------------------------------------------ */
  /* Conversations from the backend (GET /user/conversations)           */
  /* ------------------------------------------------------------------ */

  async function loadServerConversations(force, options) {
    if (!cfg.ENDPOINTS.CONVERSATIONS) return;

    const opts = options || {};
    const now = Date.now();
    if (!force && now - state.lastConversationsFetch < 15000) return;

    if (state.conversationsFetchInFlight) {
      if (!force) return;
      for (let i = 0; i < 20 && state.conversationsFetchInFlight; i++) {
        await new Promise(function (resolve) {
          window.setTimeout(resolve, 100);
        });
      }
      if (state.conversationsFetchInFlight) return;
    }

    state.lastConversationsFetch = now;
    state.conversationsFetchInFlight = true;

    let conversations = [];
    let groups = [];

    try {
      const data = await window.Auth.apiFetch(cfg.ENDPOINTS.CONVERSATIONS, { method: "GET" });
      conversations = data && Array.isArray(data.data) ? data.data : [];
    } catch (error) {
      // "no Conversations yet" simply means the user has no DMs yet.
      if (!/no conversation/i.test(String(error.message))) {
        if (opts.silent) {
          console.warn("Background conversation refresh failed:", error.message);
        } else {
          toast("Could not load conversations: " + error.message, "error");
        }
      }
    }

    try {
      const data = await window.Auth.apiFetch(cfg.ENDPOINTS.USER_GROUPS, { method: "GET" });
      groups = data && Array.isArray(data.data) ? data.data : [];
    } catch (error) {
      if (opts.silent) {
        console.warn("Background group refresh failed:", error.message);
      }
    }

    try {
      reconcileContacts(conversations, groups);
      state.serverListLoaded = true;
      renderConversations();
    } finally {
      state.conversationsFetchInFlight = false;
    }
  }

  /*
   * Rebuild the sidebar from the server's conversation list.
   * Conversations deleted from the database disappear from the sidebar.
   */
  function reconcileContacts(conversations, groups) {
    // Unread counts survive reloads through a small cache; the conversation
    // list itself always comes from the server.
    const previous = {};
    Object.keys(state.unreadCache).forEach(function (id) {
      previous[id] = { unread: state.unreadCache[id] };
    });
    state.contacts.forEach(function (contact) {
      previous[contact.id] = contact;
    });

    const next = [];
    const seen = {};
    let selfProfilePic = "";

    conversations.forEach(function (conversation) {
      // participants may be populated ({ _id, username, email, ProfilePic })
      // or plain IDs.
      const participants = (conversation.participants || []).map(function (participant) {
        if (participant && typeof participant === "object") {
          return {
            id: idString(participant._id || participant.id),
            username: typeof participant.username === "string" ? participant.username : "",
            email: typeof participant.email === "string" ? participant.email : "",
            profilePic: profilePicFrom(participant)
          };
        }
        return { id: idString(participant), username: "", email: "", profilePic: "" };
      });

      const self = participants.find(function (participant) {
        return participant.id === state.user.id;
      });
      if (self && self.profilePic) selfProfilePic = self.profilePic;

      const peer = participants.find(function (participant) {
        return participant.id && participant.id !== state.user.id;
      });
      if (!peer || seen[peer.id]) return;
      seen[peer.id] = true;

      if (peer.username) rememberKnownUser(peer);

      const saved = previous[peer.id];
      const hasRealName = saved && saved.username && saved.username.indexOf("User ") !== 0;
      const username =
        peer.username ||
        (hasRealName ? saved.username : knownUsername(peer.id)) ||
        labelForId(peer.id);

      next.push({
        id: peer.id,
        username: username,
        lastMessage:
          conversation.lastMessage != null
            ? String(conversation.lastMessage)
            : saved
              ? saved.lastMessage
              : "",
        lastMessageAt: conversation.lastMessageAt
          ? toIsoString(conversation.lastMessageAt)
          : saved
            ? saved.lastMessageAt
            : "",
        lastMessageBy:
          conversation.lastMessageBy != null
            ? idString(conversation.lastMessageBy)
            : saved
              ? saved.lastMessageBy
              : "",
        conversationId: idString(conversation._id || conversation.id),
        online: Object.prototype.hasOwnProperty.call(state.presence, peer.id)
          ? state.presence[peer.id]
          : saved
            ? saved.online
            : false,
        profilePic:
          peer.profilePic ||
          (saved && !saved.isGroup ? saved.profilePic : "") ||
          knownProfilePic(peer.id),
        unread: saved ? saved.unread || 0 : 0
      });
    });

    (groups || []).forEach(function (group) {
      const id = idString(group._id || group.id);
      if (!id || seen[id]) return;
      seen[id] = true;

      const saved = previous[id];
      next.push({
        id: id,
        username: group.GroupName || (saved ? saved.username : "") || "Group",
        lastMessage:
          group.lastmessage != null
            ? String(group.lastmessage)
            : saved
              ? saved.lastMessage
              : "",
        lastMessageAt: group.lastmessageAt
          ? toIsoString(group.lastmessageAt)
          : saved
            ? saved.lastMessageAt
            : "",
        lastMessageBy: group.lastmessageBy
          ? String(group.lastmessageBy)
          : saved
            ? saved.lastMessageBy
            : "",
        conversationId: id,
        isGroup: true,
        members: Array.isArray(group.Members) ? group.Members.map(idString) : [],
        createdBy: idString(group.CreatedBy),
        online: false,
        profilePic:
          group.GroupPic ||
          (saved && saved.isGroup ? saved.profilePic || "" : ""),
        unread: saved ? saved.unread || 0 : 0
      });
    });

    state.contacts = next;
    saveContacts();

    // The signed-in user is also a populated participant, so their own photo
    // can be shown in the profile bar without a separate /me endpoint.
    if (selfProfilePic && state.user.profilePic !== selfProfilePic) {
      state.user.profilePic = selfProfilePic;
      updateProfile();
    }
  }

  /*
   * Slow background reconciliation. Real-time updates come through the
   * "getconvo" socket event; this only catches server-side changes that
   * no event announces (e.g. conversations deleted from the database).
   */
  function startConversationsPolling() {
    if (state.pollTimer) return;
    state.pollTimer = window.setInterval(function () {
      if (document.hidden) return;
      loadServerConversations(false, { silent: true });
    }, 30000);
  }

  function stopConversationsPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = 0;
    }
  }

  /*
   * Refetch on focus as a safety net; normal updates arrive through
   * the "getconvo" socket event, so no polling is needed.
   */
  function handleVisibilityChange() {
    if (!document.hidden) {
      loadServerConversations(true, { silent: true });
    }
  }

  /*
   * Real-time sidebar updates from the backend's "getconvo" event
   * (emitted to the personal room of both the sender and the receiver).
   */
  function handleConversationsEvent(response) {
    const raw = response && response.data ? response.data : response;
    if (!raw) return;

    // The backend sends participants as [senderId, receiverId].
    const senderId = idString(raw.participants && raw.participants[0]);
    const receiverId = idString(raw.participants && raw.participants[1]);

    let peerId = "";
    let peerName = "";
    if (senderId === state.user.id) {
      peerId = receiverId;
      peerName = raw.receiverName || "";
    } else {
      peerId = senderId;
      peerName = raw.senderName || "";
    }

    if (!peerId || peerId === state.user.id) return;

    if (peerName) {
      rememberKnownUser({ id: peerId, username: peerName, email: "" });
    }

    const isActive = state.activeContact && state.activeContact.id === peerId;
    const contact = findContact(peerId);
    const isNewContent = contact && contact.lastMessage !== String(raw.lastMessage || "");

    upsertContact({
      id: peerId,
      username: peerName,
      lastMessage: raw.lastMessage !== undefined ? String(raw.lastMessage || "") : undefined,
      lastMessageAt: new Date().toISOString(),
      lastMessageBy: senderId,
      // Count the unread only if the message was not already handled by
      // receiveMessage (that handler sets lastMessage first).
      unread:
        !isActive && senderId !== state.user.id && isNewContent
          ? (contact ? contact.unread || 0 : 0) + 1
          : undefined
    });
    renderConversations();

    // Light refetch for authoritative ordering only; the name is already shown.
    loadServerConversations(true, { silent: true });
  }

  /* ------------------------------------------------------------------ */
  /* Sidebar rendering                                                  */
  /* ------------------------------------------------------------------ */

  function renderConversations() {
    if (!els.conversationList) return;

    els.conversationList.innerHTML = "";
    sortContacts();

    const query = state.searchQuery.trim().toLowerCase();
    const matches = query
      ? state.contacts.filter(function (contact) {
          return (
            contact.username.toLowerCase().indexOf(query) !== -1 ||
            contact.id.toLowerCase().indexOf(query) !== -1
          );
        })
      : state.contacts;

    const idCandidate = /^[a-f0-9]{24}$/i.test(query) ? query.toLowerCase() : "";
    const idAlreadyKnown =
      idCandidate &&
      state.contacts.some(function (contact) {
        return contact.id.toLowerCase() === idCandidate;
      });

    if (idCandidate && !idAlreadyKnown && idCandidate !== state.user.id) {
      els.conversationList.appendChild(createStartRow(idCandidate));
    }

    matches.forEach(function (contact) {
      els.conversationList.appendChild(createConversationRow(contact));
    });

    const knownIds = {};
    matches.forEach(function (contact) {
      knownIds[contact.id] = true;
    });

    // Backend user search (GET /user/search?username=...)
    const canSearchUsers = Boolean(cfg.ENDPOINTS.USER_SEARCH) && query.trim().length >= 2;
    if (canSearchUsers) {
      const remote = state.searchResults.filter(function (user) {
        return !knownIds[user.id];
      });

      if (state.searchState === "loading") {
        els.conversationList.appendChild(createSearchNote("Searching users…"));
      } else if (state.searchState === "error") {
        els.conversationList.appendChild(
          createSearchNote("Could not search users. Try again in a moment.")
        );
      } else if (remote.length > 0) {
        els.conversationList.appendChild(createSearchLabel("Echo users"));
        remote.forEach(function (user) {
          els.conversationList.appendChild(createSearchResultRow(user, pickSidebarUser));
        });
      } else if (matches.length === 0 && !(idCandidate && !idAlreadyKnown)) {
        els.conversationList.appendChild(createSearchNote("No users found."));
      }
    }

    const nothingToShow =
      matches.length === 0 &&
      !(idCandidate && !idAlreadyKnown) &&
      (!canSearchUsers || (state.searchState !== "loading" && remoteResultsEmpty()));

    els.sidebarEmpty.hidden = !nothingToShow;

    if (els.sidebarEmptyText) {
      els.sidebarEmptyText.textContent = query
        ? "No matches. Try searching a username."
        : "No conversations yet. Search a username to start chatting.";
    }

    if (els.conversationCount) {
      els.conversationCount.textContent = String(state.contacts.length);
    }
  }

  function remoteResultsEmpty() {
    return state.searchResults.length === 0;
  }

  function createSearchLabel(text) {
    const label = document.createElement("div");
    label.className = "search-section-label";
    label.textContent = text;
    return label;
  }

  function createSearchNote(text) {
    const note = document.createElement("div");
    note.className = "search-note";
    note.textContent = text;
    return note;
  }

  function createSearchResultRow(user, onPick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "conversation-item user-result";

    const id = idString(user.id);
    const online = Object.prototype.hasOwnProperty.call(state.presence, id)
      ? state.presence[id]
      : false;

    button.appendChild(
      createAvatar(user.username, user.id, "avatar-md", online, user.profilePic)
    );

    const body = document.createElement("div");
    body.className = "conversation-body";

    const name = document.createElement("div");
    name.className = "conversation-name";
    name.textContent = user.username;

    const email = document.createElement("div");
    email.className = "conversation-preview";
    email.textContent = user.email || user.id;

    body.appendChild(name);
    body.appendChild(email);
    button.appendChild(body);

    button.addEventListener("click", function () {
      onPick(user);
    });
    return button;
  }

  function pickSidebarUser(user) {
    rememberKnownUser(user);
    state.searchResults = [];
    state.searchState = "idle";
    if (els.searchInput) els.searchInput.value = "";
    state.searchQuery = "";
    if (els.clearSearch) els.clearSearch.hidden = true;

    openConversation({
      id: user.id,
      username: user.username,
      profilePic: user.profilePic || ""
    });
  }

  async function fetchUsers(query) {
    const path =
      cfg.ENDPOINTS.USER_SEARCH + "?username=" + encodeURIComponent(query);
    const data = await window.Auth.apiFetch(path, { method: "GET" });
    const users = Array.isArray(data && data.users) ? data.users : [];

    return users
      .map(function (user) {
        const id = idString(user._id || user.id);
        return {
          id: id,
          username: user.username || labelForId(id),
          email: user.email || "",
          profilePic: profilePicFrom(user)
        };
      })
      .filter(function (user) {
        return user.id && user.id !== state.user.id;
      });
  }

  function scheduleSidebarSearch() {
    window.clearTimeout(state.searchTimer);
    state.searchTimer = window.setTimeout(runSidebarSearch, 350);
  }

  async function runSidebarSearch() {
    const query = state.searchQuery.trim();

    if (query.length < 2 || !cfg.ENDPOINTS.USER_SEARCH) {
      state.searchToken += 1;
      state.searchResults = [];
      state.searchState = "idle";
      renderConversations();
      return;
    }

    const token = state.searchToken + 1;
    state.searchToken = token;
    state.searchState = "loading";
    renderConversations();

    try {
      const users = await fetchUsers(query);
      if (token !== state.searchToken) return;

      users.forEach(rememberKnownUser);
      state.searchResults = users;
      state.searchState = "done";
    } catch (error) {
      if (token !== state.searchToken) return;

      state.searchResults = [];
      // "user not found" just means no results.
      state.searchState = /user not found/i.test(String(error.message)) ? "done" : "error";
    }

    renderConversations();
  }

  function createConversationRow(contact) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "conversation-item";
    button.dataset.id = contact.id;

    if (state.activeContact && state.activeContact.id === contact.id) {
      button.classList.add("active");
    }
    if (contact.isGroup) button.classList.add("group-item");

    button.addEventListener("click", function () {
      if (contact.isGroup) openGroup(contact);
      else openConversation(contact);
    });

    const avatar = createAvatar(
      contact.username,
      contact.id,
      "avatar-md",
      contact.online,
      contact.profilePic
    );
    if (contact.isGroup && !contact.profilePic) {
      avatar.textContent = "👥";
      avatar.classList.add("group-avatar");
    }
    button.appendChild(avatar);

    const body = document.createElement("div");
    body.className = "conversation-body";

    const top = document.createElement("div");
    top.className = "conversation-top";

    const name = document.createElement("span");
    name.className = "conversation-name";
    name.textContent = contact.username;

    const time = document.createElement("time");
    time.className = "conversation-time";
    time.textContent = contact.lastMessageAt ? formatListTime(contact.lastMessageAt) : "";

    top.appendChild(name);
    top.appendChild(time);

    const bottom = document.createElement("div");
    bottom.className = "conversation-bottom";

    const preview = document.createElement("span");
    preview.className = "conversation-preview";
    // The backend now stores "📷 Photo" for image-only messages, so an empty
    // preview only happens for genuinely empty conversations. Show nothing
    // rather than a confusing "No messages yet" on an existing row.
    preview.textContent = contact.lastMessage
      ? (contact.lastMessageBy === state.user.id ? "You: " : "") + previewText(contact.lastMessage)
      : "";

    bottom.appendChild(preview);

    if (contact.unread > 0) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = contact.unread > 99 ? "99+" : String(contact.unread);
      bottom.appendChild(badge);
    }

    body.appendChild(top);
    body.appendChild(bottom);
    button.appendChild(body);

    return button;
  }

  function createStartRow(id) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "conversation-item start-row";

    const icon = document.createElement("div");
    icon.className = "avatar avatar-md start-avatar";
    icon.textContent = "+";

    const body = document.createElement("div");
    body.className = "conversation-body";

    const title = document.createElement("div");
    title.className = "conversation-name";
    title.textContent = "Start a chat with this ID";

    const preview = document.createElement("div");
    preview.className = "conversation-preview";
    preview.textContent = id;

    body.appendChild(title);
    body.appendChild(preview);

    button.appendChild(icon);
    button.appendChild(body);

    button.addEventListener("click", function () {
      openConversation({ id: id, username: labelForId(id) });
    });

    return button;
  }

  /* ------------------------------------------------------------------ */
  /* Header / presence                                                  */
  /* ------------------------------------------------------------------ */

  function updateProfile() {
    if (!state.user) return;

    if (els.profileName) els.profileName.textContent = state.user.username;
    setAvatar(els.profileAvatar, state.user.username, state.user.id, state.user.profilePic);
    updateConnectionUI(state.connectionState);
  }

  function updateChatHeader() {
    const contact = state.activeContact;
    if (!contact) return;

    if (els.chatName) els.chatName.textContent = contact.username;

    if (els.chatAvatar) {
      if (contact.isGroup && !contact.profilePic) {
        els.chatAvatar.classList.add("group-avatar");
        els.chatAvatar.classList.remove("has-photo");
        els.chatAvatar.textContent = "👥";
      } else {
        els.chatAvatar.classList.remove("group-avatar");
        setAvatar(els.chatAvatar, contact.username, contact.id, contact.profilePic);
      }
    }

    if (els.editGroupNameBtn) {
      els.editGroupNameBtn.hidden = !contact.isGroup;
    }
    if (els.addGroupMemberBtn) {
      els.addGroupMemberBtn.hidden = !contact.isGroup;
    }
    if (els.leaveGroupBtn) {
      els.leaveGroupBtn.hidden = !contact.isGroup;
    }

    if (els.chatStatusText) {
      if (contact.isGroup) {
        const count = contact.members ? contact.members.length : 0;
        els.chatStatusText.textContent =
          "Group · " + count + (count === 1 ? " member" : " members");
      } else {
        els.chatStatusText.textContent = contact.online ? "Online" : "Offline";
      }
    }
    if (els.chatStatusDot) {
      els.chatStatusDot.className =
        "status-dot" + (!contact.isGroup && contact.online ? " online" : "");
    }
  }

  function updateConnectionUI(connectionState) {
    state.connectionState = connectionState;

    const connected = connectionState === "connected";
    const connecting =
      connectionState === "connecting" ||
      connectionState === "reconnecting" ||
      connectionState === "error";

    if (els.profileStatusText) {
      els.profileStatusText.textContent = connected
        ? "Connected"
        : connecting
          ? "Connecting..."
          : "Offline";
    }

    if (els.profileStatusDot) {
      els.profileStatusDot.className = "status-dot" + (connected ? " online" : "");
    }

    if (els.connectionPill) {
      els.connectionPill.textContent = connected
        ? "Live"
        : connecting
          ? "Connecting"
          : "Offline";
      els.connectionPill.className =
        "connection-pill " + (connected ? "live" : connecting ? "connecting" : "offline");
    }

    updateComposerState();
  }

  function setPresence(userId, online) {
    const id = idString(userId);
    if (!id) return;

    // Remember it even when the contact has not loaded yet.
    state.presence[id] = Boolean(online);

    const contact = findContact(id);
    if (contact) {
      contact.online = Boolean(online);
      saveContacts();
    }

    if (state.activeContact && state.activeContact.id === id) {
      state.activeContact.online = Boolean(online);
      updateChatHeader();
    }

    // Search results can show a user before a conversation exists, so the
    // sidebar needs a repaint even when no contact row was updated.
    renderConversations();
    if (
      state.modalResults.length &&
      els.newChatModal &&
      !els.newChatModal.hidden
    ) {
      renderModalResults(state.modalResults);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Message rendering                                                  */
  /* ------------------------------------------------------------------ */

  function createDateDivider(value) {
    const divider = document.createElement("div");
    divider.className = "date-divider";
    divider.textContent = formatDateDivider(value);
    return divider;
  }

  /* Group activity such as "X left the group". These are live-only notices,
   * not stored messages, so they are appended straight to the message list. */
  function appendSystemMessage(text) {
    if (!els.messages) return;

    const row = document.createElement("div");
    row.className = "system-message";

    const pill = document.createElement("span");
    pill.className = "system-message-text";
    pill.textContent = text;

    row.appendChild(pill);
    els.messages.appendChild(row);

    if (els.messagesEmpty) els.messagesEmpty.hidden = true;
    if (state.pinnedToBottom) scrollToBottom(true);
  }

  /* A clickable file card: PDF logo, file name, size and MIME type.
   * Clicking it opens the stored upload URL in a new tab. */
  function createAttachmentCard(file) {
    const isPdf = isPdfAttachment(file);
    const link = document.createElement("a");
    link.className = "attachment-card" + (isPdf ? " is-pdf" : "");
    link.href = file.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = "Open " + (file.name || "attachment");

    const icon = document.createElement("span");
    icon.className = "attachment-icon";
    icon.textContent = isPdf ? "PDF" : "📎";

    const info = document.createElement("span");
    info.className = "attachment-info";

    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = file.name || "Attachment";

    const meta = document.createElement("span");
    meta.className = "attachment-meta";
    meta.textContent = [formatFileSize(file.size), file.mimetype]
      .filter(Boolean)
      .join(" · ");

    info.appendChild(name);
    info.appendChild(meta);
    link.appendChild(icon);
    link.appendChild(info);
    return link;
  }

  /* Renders message text, turning any PDF upload URL inside it into a
   * document card. A caption and the URL can share the content field
   * ("caption\nurl"), so the text around the URL is kept. */
  function appendMessageContent(bubble, content) {
    const text = String(content || "");

    const appendText = function (chunk) {
      const trimmed = chunk.replace(/^[\s]+|[\s]+$/g, "");
      if (!trimmed) return;
      const paragraph = document.createElement("p");
      paragraph.className = "message-text";
      paragraph.textContent = trimmed;
      bubble.appendChild(paragraph);
    };

    PDF_URL_RE.lastIndex = 0;
    let cursor = 0;
    let match = PDF_URL_RE.exec(text);

    if (!match) {
      appendText(text);
      return;
    }

    while (match) {
      appendText(text.slice(cursor, match.index));

      const link = document.createElement("a");
      link.className = "message-doc";
      link.href = match[0];
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = "Open PDF";

      const icon = document.createElement("span");
      icon.className = "message-doc-icon";
      icon.textContent = "📄";

      const name = document.createElement("span");
      name.className = "message-doc-name";
      name.textContent = pdfFileName(match[0]);

      link.appendChild(icon);
      link.appendChild(name);
      bubble.appendChild(link);

      cursor = match.index + match[0].length;
      match = PDF_URL_RE.exec(text);
    }

    appendText(text.slice(cursor));
    PDF_URL_RE.lastIndex = 0;
  }

  function createMessageElement(message, options) {
    const buildOpts = options || {};
    const fragment = document.createDocumentFragment();
    const key = dateKey(message.createdAt);

    if (key && key !== state.lastRenderedDate && !buildOpts.standalone) {
      fragment.appendChild(createDateDivider(message.createdAt));
    }

    const isMine = message.senderId === state.user.id;
    const isGroupMessage = Boolean(message.groupId || state.activeGroupId);
    const row = document.createElement("div");
    row.className = "message-row " + (isMine ? "sent" : "received");
    if (message.id) row.dataset.messageId = message.id;

    let senderName = message.senderName || "";
    if (isMine) {
      // Group chats need a name on every bubble; DMs keep the cleaner
      // "sent by me" bubble without a repeated name.
      senderName = isGroupMessage ? senderName || state.user.username || "You" : "";
    } else if (!senderName) {
      senderName = state.activeContact
        ? state.activeContact.username
        : labelForId(message.senderId);
    }

    if (!isMine) {
      const online = state.activeContact ? state.activeContact.online : false;
      const senderContact = findContact(message.senderId);
      const senderProfilePic =
        state.activeContact && message.senderId === state.activeContact.id
          ? state.activeContact.profilePic || ""
          : senderContact && !senderContact.isGroup
            ? senderContact.profilePic || ""
            : "";
      row.appendChild(
        createAvatar(
          senderName,
          message.senderId,
          "avatar-sm",
          online,
          senderProfilePic
        )
      );
    }

    const bubble = document.createElement("div");
    const hasMedia =
      message.imgUrl.length > 0 ||
      message.videoUrl.length > 0 ||
      message.attachments.length > 0;
    bubble.className = "bubble" + (hasMedia ? " has-image" : "");

    if ((!isMine || isGroupMessage) && senderName) {
      const nameTag = document.createElement("span");
      nameTag.className = "message-sender";
      nameTag.textContent = senderName;
      bubble.appendChild(nameTag);
    }

    if (message.imgUrl.length || message.videoUrl.length) {
      // Images grow when they load; follow the bottom as each one does.
      const followOnGrowth = function () {
        if (isMine || state.pinnedToBottom) scrollToBottom(false);
      };

      message.imgUrl.forEach(function (url) {
        const image = document.createElement("img");
        image.className = "message-image";
        image.src = url;
        image.alt = message.content ? "Shared image" : "Image message";
        // "lazy" is unreliable inside a scroll container: an image that is
        // not yet loaded has no height, so it can stay permanently unloaded
        // and the auto-scroll misses it. Chat images load eagerly instead.
        image.addEventListener("load", followOnGrowth);
        image.addEventListener("click", function () {
          window.open(url, "_blank", "noopener");
        });
        bubble.appendChild(image);
      });

      message.videoUrl.forEach(function (url) {
        const video = document.createElement("video");
        video.className = "message-video";
        video.src = url;
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        // The player box also grows once the metadata is known.
        video.addEventListener("loadedmetadata", followOnGrowth);
        bubble.appendChild(video);
      });
    }

    message.attachments.forEach(function (file) {
      bubble.appendChild(createAttachmentCard(file));
    });

    if (message.content) {
      appendMessageContent(bubble, message.content);
    }

    const meta = document.createElement("div");
    meta.className = "message-meta";

    const time = document.createElement("time");
    time.dateTime = message.createdAt;
    time.textContent = formatTime(message.createdAt);

    meta.appendChild(time);
    bubble.appendChild(meta);

    // Reaction trigger: a small smiley on the bubble's outer corner opens
    // the picker. Only for messages the server identified with an id —
    // reactions are keyed by messageId in the backend.
    if (message.id) {
      const reactBtn = document.createElement("button");
      reactBtn.type = "button";
      reactBtn.className = "react-btn";
      reactBtn.title = "React";
      reactBtn.setAttribute("aria-label", "Add a reaction");
      reactBtn.textContent = "🙂";
      reactBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        openReactionPicker(row, message);
      });
      bubble.appendChild(reactBtn);
    }

    // Only my own messages get a delete button. DMs and group messages live
    // in different models, so handleDeleteMessage picks the matching route.
    if (message.id && isMine) {
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "delete-msg-btn";
      deleteBtn.title = "Delete message";
      deleteBtn.setAttribute("aria-label", "Delete message");
      deleteBtn.textContent = "🗑";
      deleteBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        handleDeleteMessage(message);
      });
      bubble.appendChild(deleteBtn);
    }

    // Reaction badges: group messages can have several, so render one pill
    // per emoji with a count. Clicking a pill toggles that emoji for me.
    if (
      (Array.isArray(message.reactions) && message.reactions.length) ||
      message.react
    ) {
      const list = document.createElement("div");
      list.className = "reaction-list";
      const buckets = [];

      (message.reactions || []).forEach(function (entry) {
        let bucket = buckets.find(function (item) {
          return item.emoji === entry.emoji;
        });
        if (!bucket) {
          bucket = { emoji: entry.emoji, count: 0, mine: false };
          buckets.push(bucket);
        }
        bucket.count += 1;
        if (entry.reactedBy && entry.reactedBy === idString(state.user.id)) {
          bucket.mine = true;
        }
      });

      // DMs only carry a single emoji string, with no per-user entries.
      if (!buckets.length && message.react) {
        buckets.push({ emoji: message.react, count: 1, mine: true });
      }

      buckets.sort(function (a, b) {
        return (
          REACTIONS.findIndex(function (r) { return r.value === a.emoji; }) -
          REACTIONS.findIndex(function (r) { return r.value === b.emoji; })
        );
      });

      buckets.forEach(function (bucket) {
        const known = REACTIONS.find(function (r) {
          return r.value === bucket.emoji;
        });
        const badge = document.createElement("button");
        badge.type = "button";
        badge.className = "reaction-badge" + (bucket.mine ? " mine" : "");
        badge.textContent =
          (known ? known.emoji : bucket.emoji) +
          (bucket.count > 1 ? " " + bucket.count : "");
        badge.title =
          (bucket.mine ? "Remove " : "Add ") +
          (known ? known.value.toLowerCase() : bucket.emoji);
        badge.addEventListener("click", function (event) {
          event.stopPropagation();
          handleReact(message, bucket.emoji);
        });
        list.appendChild(badge);
      });

      bubble.appendChild(list);
    }

    row.appendChild(bubble);
    fragment.appendChild(row);

    return fragment;
  }

  function appendMessageToStateAndDom(raw, options) {
    const opts = options || {};
    const message = normalizeMessage(raw);

    if (
      !message.content &&
      !message.imgUrl.length &&
      !message.videoUrl.length &&
      !message.attachments.length
    ) {
      return false;
    }
    if (isDuplicate(message)) return false;

    markSeen(message);
    state.messages.push(message);
    els.messages.appendChild(createMessageElement(message));
    state.lastRenderedDate = dateKey(message.createdAt);

    if (opts.scroll !== false) {
      scrollToBottom(opts.smooth !== false);
    }

    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Reactions                                                          */
  /* ------------------------------------------------------------------ */

  function findMessageById(id) {
    const target = String(id || "").toLowerCase();
    return (
      state.messages.filter(function (m) {
        return m.id && m.id.toLowerCase() === target;
      })[0] || null
    );
  }

  /* Replaces one message row's DOM with a fresh render of the updated
   * message. Standalone build: no date divider, scroll position untouched. */
  function replaceMessageRow(message) {
    if (!message || !message.id || !els.messages) return;
    const row = els.messages.querySelector(
      '.message-row[data-message-id="' + message.id + '"]'
    );
    if (!row) return;
    const built = createMessageElement(message, { standalone: true });
    const fresh = built.querySelector(".message-row");
    if (fresh) row.replaceWith(fresh);
  }

  let reactionPicker = null;
  /* Skips the client's own receiveReact echo for a moment after acting, so
   * the optimistic HTTP update is not fought by the relayed broadcast. */
  let reactEchoGuard = null;

  /* Applies a reaction relayed from the conversation room. DMs carry a single
   * emoji (or null); groups carry the full updated reactions array from the
   * API response, so every client gets the same authoritative state. */
  function applyIncomingReact(payload) {
    const data = payload || {};
    const messageId = String(data.messageId || "");
    if (!messageId) return;

    // Skip only my own echo — a different member reacting moments later must
    // still update this client, so the payload has to match exactly.
    if (
      reactEchoGuard &&
      reactEchoGuard.id.toLowerCase() === messageId.toLowerCase() &&
      Date.now() < reactEchoGuard.until &&
      JSON.stringify(data.react) === reactEchoGuard.react
    ) {
      return;
    }

    const message = findMessageById(messageId);
    if (!message) return;

    if (Array.isArray(data.react)) {
      const incoming = normalizeMessage({ react: data.react });
      message.reactions = incoming.reactions;
      message.react = incoming.react;
    } else {
      message.react = data.react ? String(data.react) : null;
      message.reactions = [];
    }
    replaceMessageRow(message);
  }

  function closeReactionPicker() {
    if (reactionPicker) {
      reactionPicker.remove();
      reactionPicker = null;
    }
  }

  function openReactionPicker(row, message) {
    closeReactionPicker();

    const picker = document.createElement("div");
    picker.className = "reaction-picker";
    REACTIONS.forEach(function (r) {
      const option = document.createElement("button");
      option.type = "button";
      option.className =
        "reaction-option" + (isReactionActive(message, r.value) ? " active" : "");
      option.textContent = r.emoji;
      option.title = r.value.toLowerCase();
      option.addEventListener("click", function (event) {
        event.stopPropagation();
        closeReactionPicker();
        handleReact(message, r.value);
      });
      picker.appendChild(option);
    });

    document.body.appendChild(picker);

    // Anchor above the bubble (below it when there is no room at the top).
    const anchor = row.querySelector(".bubble") || row;
    const rect = anchor.getBoundingClientRect();
    const width = picker.offsetWidth;
    const height = picker.offsetHeight;
    let left = rect.left + rect.width / 2 - width / 2 + window.scrollX;
    left = Math.max(8, Math.min(left, window.scrollX + window.innerWidth - width - 8));
    let top = rect.top - height - 8 + window.scrollY;
    if (top < window.scrollY + 8) top = rect.bottom + 8 + window.scrollY;
    picker.style.left = left + "px";
    picker.style.top = top + "px";
    reactionPicker = picker;
  }

  /* POST /user/reactmsg/:messageId (DMs) or /user/react/groupmsg/:messageId
   * (groups). The API returns the final state, which is also what gets
   * relayed over the socket. */
  async function handleReact(message, react) {
    if (!message || !message.id) {
      toast("Open the conversation again to react to this message.", "error");
      return;
    }

    try {
      const isGroup = Boolean(message.groupId || state.activeGroupId);
      const saved = await requestReactToggle(message.id, react, isGroup);

      // DMs use one emoji string; groups use the whole [{reactedBy, emoji}]
      // array so other members can render every person's reaction.
      const finalReact = isGroup ? saved.reactions : saved.react;
      if (saved) {
        message.reactions = isGroup ? saved.reactions : [];
        message.react = saved.react;
        replaceMessageRow(message);
      }

      // The HTTP call only persists; the backend relays through reactMsg for
      // DMs and reactGroupMsg for groups. Short-guard our own echo so this
      // client does not re-render itself.
      reactEchoGuard = {
        id: message.id,
        react: JSON.stringify(finalReact),
        until: Date.now() + 4000
      };
      const event = isGroup
        ? cfg.SOCKET.EVENTS.SEND_GROUP_REACT
        : cfg.SOCKET.EVENTS.SEND_REACT;
      await window.ChatSocket.emitWithAck(event, {
        messageId: message.id,
        react: finalReact,
        ConversationId: isGroup
          ? message.groupId || state.activeGroupId
          : message.conversationId || state.activeConversationId
      });
    } catch (error) {
      toast(error.message || "Reaction could not be saved.", "error");
    }
  }

  /* Recomputes the sidebar preview for the open conversation after one of its
   * messages disappears. */
  function refreshActiveConversationPreview() {
    const contactId =
      state.activeGroupId || (state.activeContact && state.activeContact.id);
    if (!contactId) return;

    const last = state.messages[state.messages.length - 1];
    upsertContact(
      {
        id: contactId,
        lastMessage: last
          ? last.content ||
            (last.attachments.length
              ? attachmentLabel(last.attachments[0])
              : last.imgUrl.length
                ? IMAGE_PLACEHOLDER
                : last.videoUrl.length
                  ? VIDEO_PLACEHOLDER
                  : "")
          : "",
        lastMessageAt: last ? last.createdAt : "",
        lastMessageBy: last ? last.senderId : ""
      },
      false
    );
    state.activeContact = findContact(contactId) || state.activeContact;
  }

  /* Drops a deleted message from local state and the DOM. Also used for
   * deletions announced over the socket to the other participant. */
  function removeMessageFromView(messageId) {
    const id = String(messageId || "");
    if (!id) return false;

    const before = state.messages.length;
    state.messages = state.messages.filter(function (item) {
      return String(item.id) !== id;
    });

    const row = els.messages.querySelector(
      '.message-row[data-message-id="' + id + '"]'
    );
    if (row) row.remove();

    if (state.messages.length === before) return false;

    refreshActiveConversationPreview();
    if (els.messagesEmpty) els.messagesEmpty.hidden = state.messages.length > 0;
    renderConversations();
    return true;
  }

  /* Deletes one of my messages through the DM or group socket event, then
   * drops its row and refreshes the conversation preview. */
  async function handleDeleteMessage(message) {
    if (!message || !message.id) {
      toast("Open the conversation again to delete this message.", "error");
      return;
    }
    const isGroupMessage = Boolean(message.groupId || state.activeGroupId);

    const confirmed = await askConfirm({
      eyebrow: "Delete message",
      title: "Delete this message?",
      message: "This message will be permanently removed from the conversation.",
      confirmLabel: "Delete message"
    });
    if (!confirmed) return;

    try {
      const event = isGroupMessage
        ? cfg.SOCKET.EVENTS.DELETE_GROUP_MESSAGE
        : cfg.SOCKET.EVENTS.DELETE_MESSAGE;
      const response = await window.ChatSocket.emitWithAck(event, {
        messageId: message.id
      });
      if (!response || response.success !== true) {
        throw new Error(
          (response && (response.message || response.data)) ||
            "Message could not be deleted."
        );
      }

      removeMessageFromView(message.id);
      toast("Message deleted.", "success");
    } catch (error) {
      toast(error.message || "Message could not be deleted.", "error");
    }
  }

  async function requestReactToggle(messageId, react, isGroup) {
    const endpoint = isGroup ? cfg.ENDPOINTS.GROUP_REACT_MSG : cfg.ENDPOINTS.REACT_MSG;
    const response = await fetch(
      cfg.BACKEND_URL + endpoint + encodeURIComponent(messageId),
      {
        method: "POST",
        headers: {
          Authorization: window.Auth.getToken(),
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ react: react })
      }
    );

    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }

    if (!response.ok || !payload || !payload.data) {
      throw new Error(
        (payload && payload.message) || "Reaction could not be saved."
      );
    }
    return normalizeMessage(payload.data);
  }

  function scrollToBottom(smooth) {
    if (!els.messagesWrap) return;
    state.pinnedToBottom = true;
    // Always scroll instantly: the CSS declares scroll-behavior: smooth, so
    // behavior "auto" would animate — and a smooth animation silently never
    // completes in a throttled/hidden tab (no frames = no scroll at all).
    els.messagesWrap.scrollTo({
      top: els.messagesWrap.scrollHeight,
      behavior: "instant"
    });
  }

  /* Tracks whether the user is reading at (or near) the bottom. Whenever
   * they scroll away, following stops; scrolling back re-enables it. */
  function updatePinnedToBottom() {
    if (!els.messagesWrap) return;
    const gap =
      els.messagesWrap.scrollHeight -
      els.messagesWrap.scrollTop -
      els.messagesWrap.clientHeight;
    state.pinnedToBottom = gap < 160;
  }

  function showMessagesError(message) {
    els.messages.innerHTML = "";

    const box = document.createElement("div");
    box.className = "messages-error";

    const icon = document.createElement("div");
    icon.className = "messages-error-icon";
    icon.textContent = "!";

    const title = document.createElement("h3");
    title.textContent = "Could not load this conversation";

    const copy = document.createElement("p");
    copy.textContent = message || "Please try again.";

    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-ghost";
    retry.textContent = "Try again";
    retry.addEventListener("click", function () {
      if (state.activeContact) openConversation(state.activeContact, { force: true });
    });

    box.appendChild(icon);
    box.appendChild(title);
    box.appendChild(copy);
    box.appendChild(retry);
    els.messages.appendChild(box);
  }

  /* ------------------------------------------------------------------ */
  /* Conversations                                                      */
  /* ------------------------------------------------------------------ */

  function showChatView() {
    if (els.welcomeState) els.welcomeState.hidden = true;
    if (els.chatView) els.chatView.hidden = false;
  }

  /* Clears the open group chat and returns to the welcome state. Used when
   * the current user leaves the group (from this tab or another one). */
  function closeActiveGroupChat() {
    closeGroupModal();
    state.activeGroupId = "";
    state.activeContact = null;
    state.activeConversationId = "";
    state.messages = [];
    state.seenKeys.clear();
    state.lastRenderedDate = "";
    els.messages.innerHTML = "";
    els.chatView.hidden = true;
    els.welcomeState.hidden = false;
    document.body.classList.remove("chat-open");
  }

  async function openGroup(contact) {
    if (!contact || !contact.id) return;

    const id = idString(contact.id);
    const saved = findContact(id) || contact;
    saved.unread = 0;
    saveContacts();

    state.activeGroupId = id;
    state.activeContact = saved;
    state.activeConversationId = id;
    state.messages = [];
    state.seenKeys.clear();
    state.lastRenderedDate = "";
    closeReactionPicker();
    state.loadToken += 1;
    const loadToken = state.loadToken;

    els.messages.innerHTML = "";
    els.messagesLoading.hidden = false;
    els.messagesEmpty.hidden = true;

    showChatView();
    updateChatHeader();
    renderConversations();
    document.body.classList.add("chat-open");

    try {
      const response = await window.ChatSocket.emitWithAck(
        cfg.SOCKET.EVENTS.LOAD_GROUP_MESSAGES,
        { groupId: id }
      );
      if (loadToken !== state.loadToken) return;
      if (!response || response.success !== true) {
        throw new Error((response && response.message) || "Could not load group messages.");
      }

      const history = Array.isArray(response.data) ? response.data.slice() : [];
      rememberGroupSenders(history);
      history.sort(function (a, b) {
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      });
      history.forEach(function (message) {
        appendMessageToStateAndDom(message, { scroll: false });
      });

      els.messagesLoading.hidden = true;
      els.messagesEmpty.hidden = state.messages.length > 0;
      updateChatHeader();
      renderConversations();
      if (state.messages.length) scrollToBottom(false);
    } catch (error) {
      if (loadToken !== state.loadToken) return;
      els.messagesLoading.hidden = true;
      els.messagesEmpty.hidden = true;
      showMessagesError(error.message || "Could not load group messages.");
      toast(error.message || "Could not load group messages.", "error");
    }
  }

  async function openConversation(contact, options) {
    if (!contact || !contact.id) return;

    const opts = options || {};
    const id = String(contact.id).toLowerCase();

    if (id === state.user.id) {
      toast("You cannot start a conversation with yourself.", "error");
      return;
    }

    // Always reload from the server when entering a conversation, so the
    // view reflects the database (including messages deleted on the server).

    const existing = findContact(id);
    const merged = {
      id: id,
      username: contact.username || (existing && existing.username) || labelForId(id),
      // No conversation row is needed to know presence - the socket already
      // told us whether this user is online.
      online: Object.prototype.hasOwnProperty.call(state.presence, id)
        ? state.presence[id]
        : existing
          ? existing.online
          : false,
      unread: 0,
      profilePic:
        profilePicFrom(contact) ||
        (existing && existing.profilePic) ||
        knownProfilePic(id) ||
        "",
      lastMessage: existing ? existing.lastMessage : "",
      lastMessageAt: existing ? existing.lastMessageAt : "",
      conversationId: existing ? existing.conversationId : ""
    };

    state.activeContact = merged;
    state.activeConversationId = merged.conversationId || "";
    state.activeGroupId = "";
    state.messages = [];
    state.seenKeys.clear();
    state.lastRenderedDate = "";
    closeReactionPicker();
    state.loadToken += 1;
    const loadToken = state.loadToken;

    if (existing) {
      existing.unread = 0;
      saveContacts();
    }

    els.messages.innerHTML = "";
    els.messagesLoading.hidden = false;
    els.messagesEmpty.hidden = true;

    showChatView();
    updateChatHeader();
    renderConversations();
    document.body.classList.add("chat-open");

    try {
      const response = await window.ChatSocket.emitWithAck(cfg.SOCKET.EVENTS.LOAD_MESSAGES, {
        to: id
      });

      // The user switched conversations while this request was in flight.
      if (loadToken !== state.loadToken) return;

      if (!response || response.success !== true) {
        throw new Error((response && response.message) || "Could not load messages.");
      }

      const history = Array.isArray(response.messages) ? response.messages.slice() : [];
      const messagesDuringLoad = state.messages.slice();

      history.sort(function (a, b) {
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      });

      const savedContact = upsertContact(
        {
          id: id,
          username: merged.username,
          overrideName: Boolean(opts.overrideName)
        },
        false
      );

      if (savedContact) state.activeContact = savedContact;

      const firstWithConversation = history.find(function (message) {
        return message.ConversationId || message.conversationId;
      });

      if (firstWithConversation) {
        state.activeConversationId = idString(
          firstWithConversation.ConversationId || firstWithConversation.conversationId
        );
      }

      // Rebuild the list, keeping messages that arrived while loading.
      state.messages = [];
      state.seenKeys.clear();
      state.lastRenderedDate = "";
      els.messages.innerHTML = "";

      const combined = history.concat(messagesDuringLoad);
      combined.sort(function (a, b) {
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      });

      combined.forEach(function (message) {
        appendMessageToStateAndDom(message, { scroll: false });
      });

      const lastMessage = state.messages[state.messages.length - 1];
      if (lastMessage) {
        // Media-only messages carry no caption; show the matching placeholder
        // in the sidebar instead of wiping the preview to an empty string.
        upsertContact(
          {
            id: id,
            lastMessage:
              lastMessage.content ||
              (lastMessage.attachments.length
                ? attachmentLabel(lastMessage.attachments[0])
                : lastMessage.imgUrl.length
                  ? IMAGE_PLACEHOLDER
                  : lastMessage.videoUrl.length
                    ? VIDEO_PLACEHOLDER
                    : ""),
            lastMessageAt: lastMessage.createdAt,
            lastMessageBy: lastMessage.senderId
          },
          false
        );
        state.activeContact = findContact(id) || state.activeContact;
      }

      els.messagesLoading.hidden = true;
      els.messagesEmpty.hidden = state.messages.length > 0;
      updateChatHeader();
      renderConversations();

      if (state.messages.length > 0) scrollToBottom(false);
    } catch (error) {
      if (loadToken !== state.loadToken) return;

      els.messagesLoading.hidden = true;
      els.messagesEmpty.hidden = true;
      showMessagesError(error.message || "Could not load messages.");
      toast(error.message || "Could not load messages.", "error");
    }
  }

  function isMessageForActiveConversation(message) {
    if (!state.activeContact) return false;
    if (message.groupId) return state.activeGroupId === message.groupId;

    const peerId = state.activeContact.id;

    if (message.conversationId && state.activeConversationId) {
      return message.conversationId === state.activeConversationId;
    }

    return (
      (message.senderId === peerId && message.receiverId === state.user.id) ||
      (message.senderId === state.user.id && message.receiverId === peerId)
    );
  }

  function updateContactFromMessage(message, isActive) {
    const peerId = message.senderId === state.user.id ? message.receiverId : message.senderId;
    if (!peerId || peerId === state.user.id) return;

    const contact = upsertContact({
      id: peerId,
      username: labelForId(peerId)
    });

    if (!contact) return;

    contact.lastMessage =
      message.content ||
      (message.attachments.length ? attachmentLabel(message.attachments[0]) : "");
    contact.lastMessageAt = message.createdAt;
    contact.lastMessageBy = message.senderId;

    if (isActive) {
      contact.unread = 0;
      if (state.activeContact && state.activeContact.id === peerId) {
        state.activeContact = contact;
      }
    } else if (message.senderId !== state.user.id) {
      contact.unread = (contact.unread || 0) + 1;
    }

    saveContacts();
    renderConversations();
  }

  function handleIncoming(response) {
    const raw = response && response.data ? response.data : response;
    if (!raw) return;

    const message = normalizeMessage(raw);
    // Media/attachment-only messages have no text but are still real messages.
    if (
      !message.senderId ||
      !message.receiverId ||
      (!message.content &&
        !message.imgUrl.length &&
        !message.videoUrl.length &&
        !message.attachments.length)
    ) {
      return;
    }
    if (message.senderId === state.user.id && message.receiverId === state.user.id) return;

    const isActive = isMessageForActiveConversation(message);
    updateContactFromMessage(message, isActive);

    if (!isActive) return;

    const appended = appendMessageToStateAndDom(raw, { scroll: true, smooth: true });
    if (appended) {
      els.messagesEmpty.hidden = true;
      if (state.activeContact) state.activeContact.unread = 0;
    }
  }

  /* The sender renders its own attachment from the ack immediately, so a
   * relayed copy (if the backend echoes to the sender too) is skipped. */
  const attachmentEcho = { urls: new Set(), until: 0 };

  function markAttachmentEcho(url) {
    attachmentEcho.urls.add(String(url));
    attachmentEcho.until = Date.now() + 6000;
  }

  function isAttachmentEcho(url) {
    return Date.now() < attachmentEcho.until && attachmentEcho.urls.has(String(url));
  }

  /* The backend emits receiveAttachment to both the conversation room and
   * the sender's personal room, so the sender can receive the same file
   * twice. Dedup by the file URL, which is stable across both copies. */
  function hasAttachmentUrl(url) {
    const target = String(url || "");
    return state.messages.some(function (message) {
      return message.attachments.some(function (file) {
        return file.url === target;
      });
    });
  }

  /* Applies a payload from the backend's receiveAttachment event. Both the
   * raw file details and a saved message document are accepted. */
  function handleIncomingAttachment(payload) {
    const data = payload && payload.data ? payload.data : payload;
    if (!data) return;

    const files = normalizeAttachments(data.attachments || [data]);
    if (!files.length || isAttachmentEcho(files[0].url) || hasAttachmentUrl(files[0].url)) {
      return;
    }

    const conversationId = idString(data.conversationId || data.ConversationId || "");
    let senderId = idString(data.senderId || "");
    let receiverId = idString(data.receiverId || "");

    /* The backend relay carries receiverId but no senderId. Infer the peer
     * so the card lands on the correct side of the receiver's chat. */
    if (!senderId) {
      if (state.activeContact && receiverId === state.user.id) {
        senderId = state.activeContact.id;
      } else {
        senderId = state.user.id;
      }
    }
    if (!receiverId) {
      receiverId =
        senderId === state.user.id
          ? state.activeContact ? state.activeContact.id : ""
          : state.user.id;
    }
    if (!senderId || !receiverId) return;

    const raw = {
      _id: data._id || data.id,
      senderId: senderId,
      receiverId: receiverId,
      content: data.content || "",
      attachments: files,
      conversationId: conversationId || state.activeConversationId,
      ConversationId: conversationId || state.activeConversationId,
      createdAt: data.createdAt || new Date().toISOString()
    };

    const isActive = isMessageForActiveConversation(raw);
    const appended = isActive
      ? appendMessageToStateAndDom(raw, { scroll: true, smooth: true })
      : false;

    if (isActive && conversationId) {
      state.activeConversationId = conversationId;
    }

    // The conversation preview keeps the file label even when the message
    // itself has null content.
    const peerId = senderId === state.user.id ? receiverId : senderId;
    upsertContact({
      id: peerId,
      lastMessage: raw.content || attachmentLabel(files[0]),
      lastMessageAt: raw.createdAt,
      lastMessageBy: senderId,
      conversationId: conversationId || undefined
    });
    renderConversations();
    if (appended) els.messagesEmpty.hidden = true;
  }

  /* Group messages arrive as bare documents on both a group room and each
   * member's personal room, so dedup before touching the sidebar. */
  async function handleGroupMessage(payload) {
    const data = payload && payload.data ? payload.data : payload;
    if (!data) return;

    let message = normalizeMessage(data);
    if (!message.groupId) return;

    // Live group emits carry only senderId. Hydrate names from the populated
    // history load so receivers see the sender instead of the group name.
    if (!message.senderName && message.senderId !== state.user.id) {
      await hydrateGroupSenderNames(message.groupId);
      message = normalizeMessage(data);
    }

    const duplicate = isDuplicate(message);
    const isActive = state.activeGroupId === message.groupId;
    const appended =
      isActive && !duplicate
        ? appendMessageToStateAndDom(message, { scroll: true, smooth: true })
        : false;
    if (duplicate) return;

    let saved = findContact(message.groupId);
    if (!saved) {
      // The backend has no getconvo-style event for groups, so create a
      // provisional row until the next authoritative sidebar refresh.
      saved = upsertContact({
        id: message.groupId,
        username: "Group",
        conversationId: message.groupId,
        isGroup: true,
        members: []
      });
    }

    if (saved) {
      saved.lastMessage =
        message.content ||
        (message.imgUrl.length
          ? IMAGE_PLACEHOLDER
          : message.videoUrl.length
            ? VIDEO_PLACEHOLDER
            : "");
      saved.lastMessageAt = message.createdAt;
      saved.lastMessageBy = message.senderId;
      if (!isActive && message.senderId !== state.user.id) {
        saved.unread = (saved.unread || 0) + 1;
      }
      saveContacts();
      renderConversations();
    }
    if (appended) els.messagesEmpty.hidden = true;
  }

  /* A member left the group. The backend broadcasts { userId, groupId,
   * usrername } to the group room (note the backend's "usrername" typo).
   * Mirror the removal locally so the header count changes immediately. */
  function handleUserLeftGroup(payload) {
    const data = payload || {};
    const groupId = idString(data.groupId || data.GroupId);
    const userId = idString(data.userId || data.UserId || data.id);
    if (!groupId || !userId) return;

    const username =
      String(data.username || data.usrername || data.Username || "") ||
      knownUsername(userId) ||
      labelForId(userId);

    const isSelf = userId === idString(state.user.id);
    const removeMember = function (target) {
      if (target && Array.isArray(target.members)) {
        target.members = target.members.filter(function (id) {
          return idString(id) !== userId;
        });
      }
    };

    removeMember(findContact(groupId));
    if (state.activeContact && idString(state.activeContact.id) === groupId) {
      removeMember(state.activeContact);
    }
    saveContacts();
    renderConversations();

    const isActive = state.activeGroupId === groupId;

    if (isActive) {
      updateChatHeader();
      if (els.groupModal && !els.groupModal.hidden) {
        renderGroupMemberManagement();
      }
      if (!isSelf) {
        appendSystemMessage(username + " left the group");
      }
    }

    // The leaver's own tab normally cleans up when the emit acknowledges.
    // This branch covers the same user leaving from another tab.
    if (isSelf && isActive && !state.groupSaving) {
      closeActiveGroupChat();
      loadServerConversations(true, { silent: true });
    }
  }

  /* Someone joined a group we have open: keep the member count in sync. */
  function handleGroupMemberAdded(payload) {
    const data = payload || {};
    const groupId = idString(data.groupId || data.GroupId);
    const userId = idString(data.userId || data.UserId);
    if (!groupId || !userId) return;

    const addMember = function (target) {
      if (!target || !Array.isArray(target.members)) return;
      const exists = target.members.some(function (id) {
        return idString(id) === userId;
      });
      if (!exists) target.members.push(userId);
    };

    addMember(findContact(groupId));
    if (state.activeContact && idString(state.activeContact.id) === groupId) {
      addMember(state.activeContact);
      updateChatHeader();
      if (els.groupModal && !els.groupModal.hidden) {
        renderGroupMemberManagement();
      }
    }
    saveContacts();
    renderConversations();
  }

  /* The current user was added to a group. Refetch the sidebar so the new
   * conversation appears immediately instead of waiting for the poll. */
  function handleGroupAdded() {
    loadServerConversations(true, { silent: true });
  }

  /* A member was removed by the group creator. The kicked user loses the
   * conversation; everyone else just sees the member count change. */
  function handleKickMember(payload) {
    const data = payload || {};
    const groupId = idString(data.groupId || data.GroupId);
    const userId = idString(data.userId || data.UserId);
    if (!groupId || !userId) return;

    const username =
      String(data.username || data.usrername || data.Username || "") ||
      knownUsername(userId) ||
      labelForId(userId);
    const isSelf = userId === idString(state.user.id);

    if (isSelf) {
      state.contacts = state.contacts.filter(function (contact) {
        return contact.id !== groupId;
      });
      saveContacts();
      if (state.activeGroupId === groupId) closeActiveGroupChat();
      renderConversations();
      loadServerConversations(true, { silent: true });
      toast("You were removed from the group.", "error");
      return;
    }

    const removeMember = function (target) {
      if (target && Array.isArray(target.members)) {
        target.members = target.members.filter(function (id) {
          return idString(id) !== userId;
        });
      }
    };

    removeMember(findContact(groupId));
    if (state.activeGroupId === groupId) {
      removeMember(state.activeContact);
      updateChatHeader();
      if (els.groupModal && !els.groupModal.hidden) {
        renderGroupMemberManagement();
      }
      appendSystemMessage(username + " was removed from the group");
    }
    saveContacts();
    renderConversations();
  }

  /* A message was deleted by its sender; remove it live for the recipient. */
  function handleMessageDeleted(payload) {
    const data = payload || {};
    removeMessageFromView(data.messageId || data._id || data.id);
  }

  function handleGroupMessagesLoaded(messages) {
    if (!Array.isArray(messages) || !messages.length) return;
    const groupId = idString(messages[0].groupId || messages[0].GroupId);
    if (!groupId || groupId !== state.activeGroupId) return;
    rememberGroupSenders(messages);
    messages
      .slice()
      .sort(function (a, b) {
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      })
      .forEach(function (message) {
        appendMessageToStateAndDom(message, { scroll: false });
      });
    els.messagesEmpty.hidden = state.messages.length > 0;
  }

  /* ------------------------------------------------------------------ */
  /* Sending                                                            */
  /* ------------------------------------------------------------------ */

  function autoResizeInput() {
    if (!els.messageInput) return;
    els.messageInput.style.height = "auto";
    els.messageInput.style.height =
      Math.min(els.messageInput.scrollHeight, 140) + "px";
  }

  function updateComposerState() {
    if (!els.sendBtn || !els.messageInput) return;

    const connected = window.ChatSocket.isConnected();
    const hasText = els.messageInput.value.trim().length > 0;
    const hasAttachment = state.pendingFiles.length > 0;

    els.sendBtn.disabled =
      !connected || (!hasText && !hasAttachment) || state.isSending;
    els.messageInput.placeholder = connected
      ? "Write a message..."
      : "Reconnecting to chat...";
  }

  /* Shows a spinner above the composer while Cloudinary uploads are in
   * flight. An empty label hides it again. */
  function setUploadStatus(label) {
    if (!els.uploadStatus) return;
    els.uploadStatus.hidden = !label;
    if (els.uploadStatusText) {
      els.uploadStatusText.textContent = label || "";
    }
    if (els.messageForm) {
      els.messageForm.classList.toggle("is-uploading", Boolean(label));
    }
  }

  function mediaUploadLabel(files) {
    const list = files || [];
    if (list.length === 1) {
      const file = list[0];
      const isVideo =
        /^video\//i.test(file.type || "") || /\.(mp4|mpe?g)$/i.test(file.name || "");
      return isVideo ? "Uploading video…" : "Uploading image…";
    }
    return "Uploading " + list.length + " files…";
  }

  /* Uploads staged files to POST /user/uploadimg (multipart, field
   * "uploads" — the backend accepts several files in one request).
   * It answers { data: { uploads: [url...], message } }. */
  async function uploadFiles(files, message) {
    setUploadStatus(mediaUploadLabel(files));
    try {
      const form = new FormData();
      files.forEach(function (file) {
        form.append("uploads", file, file.name);
      });
      if (message) form.append("body", message);

      const response = await fetch(cfg.BACKEND_URL + cfg.ENDPOINTS.UPLOAD_IMG, {
        method: "POST",
        headers: { Authorization: window.Auth.getToken() },
        body: form
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (error) {
        payload = null;
      }

      const urls =
        payload && payload.data && Array.isArray(payload.data.uploads)
          ? payload.data.uploads
          : null;

      if (!response.ok || !urls) {
        const messageText =
          payload && payload.message
            ? payload.message
            : "The files could not be uploaded.";
        throw new Error(messageText);
      }

      return {
        urls: urls.map(String),
        message: payload.data.message == null ? "" : String(payload.data.message)
      };
    } finally {
      setUploadStatus("");
    }
  }

  /* Uploads PDFs through the new POST /user/uploadAttachment endpoint
   * (multipart, field "attachments"). It answers
   * { data: [{ name, size, type, url }] }. */
  async function uploadAttachments(files) {
    setUploadStatus(
      files.length === 1
        ? "Uploading attachment…"
        : "Uploading " + files.length + " attachments…"
    );
    try {
      const form = new FormData();
      files.forEach(function (file) {
        form.append("attachments", file, file.name);
      });

      const response = await fetch(
        cfg.BACKEND_URL + cfg.ENDPOINTS.UPLOAD_ATTACHMENT,
        {
          method: "POST",
          headers: { Authorization: window.Auth.getToken() },
          body: form
        }
      );

      let payload = null;
      try {
        payload = await response.json();
      } catch (error) {
        payload = null;
      }

      const details =
        payload && payload.data && Array.isArray(payload.data) ? payload.data : null;

      if (!response.ok || !details) {
        const messageText =
          payload && payload.message
            ? payload.message
            : "The files could not be uploaded.";
        throw new Error(messageText);
      }

      return normalizeAttachments(details);
    } finally {
      setUploadStatus("");
    }
  }

  /* Splits the upload API's URL list by extension: image URLs go to the
   * message's imgURL field, video URLs to its videoURL field, and PDFs are
   * carried in the message content (the schema has no document field). */
  function splitUploadUrls(urls) {
    const imgUrls = [];
    const videoUrls = [];
    const pdfUrls = [];
    urls.forEach(function (url) {
      if (/\.(png|jpe?g|gif|webp)(\?|#|$)/i.test(url)) {
        imgUrls.push(url);
      } else if (/\.(mp4|mpe?g)(\?|#|$)/i.test(url)) {
        videoUrls.push(url);
      } else if (/\.pdf(\?|#|$)/i.test(url)) {
        pdfUrls.push(url);
      }
    });
    return { imgUrls: imgUrls, videoUrls: videoUrls, pdfUrls: pdfUrls };
  }

  function setPendingFiles(files) {
    state.pendingFiles = files || [];

    if (!els.attachmentChip) return;

    if (state.pendingFiles.length === 1) {
      if (els.attachmentName) {
        els.attachmentName.textContent = state.pendingFiles[0].name;
      }
      els.attachmentChip.hidden = false;
    } else if (state.pendingFiles.length > 1) {
      if (els.attachmentName) {
        els.attachmentName.textContent =
          state.pendingFiles[0].name + " (+" + (state.pendingFiles.length - 1) + " more)";
      }
      els.attachmentChip.hidden = false;
    } else {
      els.attachmentChip.hidden = true;
      if (els.attachmentName) els.attachmentName.textContent = "";
    }
    updateComposerState();
  }

  function isSupportedMedia(file) {
    const name = file.name || "";
    const type = file.type || "";
    if (/^image\//i.test(type) || /\.(png|jpe?g|gif|webp)$/i.test(name)) return true;
    if (/^video\/(mp4|mpeg)$/i.test(type) || /\.(mp4|mpe?g)$/i.test(name)) return true;
    if (type === "application/pdf" || /\.pdf$/i.test(name)) return true;
    return false;
  }

  function maxFileSizeFor(file) {
    if (/\.pdf$/i.test(file.name || "") || file.type === "application/pdf") {
      return 20 * 1024 * 1024;
    }
    return /\.(mp4|mpe?g)$/i.test(file.name || "") || /^video\//i.test(file.type || "")
      ? 50 * 1024 * 1024
      : 10 * 1024 * 1024;
  }

  function handleFilesSelected(event) {
    const input = event.target;
    const picked = Array.from((input.files && input.files) || []);

    if (!picked.length) return;

    const accepted = [];
    for (let i = 0; i < picked.length; i++) {
      const file = picked[i];
      if (!isSupportedMedia(file)) {
        toast(
          file.name + ": only images (PNG/JPG/GIF/WebP), MP4/MPEG videos and PDFs are supported.",
          "error"
        );
        continue;
      }
      if (file.size > maxFileSizeFor(file)) {
        toast(file.name + ": images are limited to 10 MB, videos to 50 MB, PDFs to 20 MB.", "error");
        continue;
      }
      accepted.push(file);
    }

    if (accepted.length) setPendingFiles(accepted);
    input.value = "";
  }

  /* Remembers the conversation id returned by sendMessage so the attachment
   * event has a room to target, even in a brand-new conversation. */
  function rememberConversationId(data) {
    const id = idString(
      data && (data.ConversationId || data.conversationId)
    );
    if (!id) return false;
    state.activeConversationId = id;
    upsertContact({ id: state.activeContact.id, conversationId: id }, false);
    state.activeContact = findContact(state.activeContact.id) || state.activeContact;
    return true;
  }

  async function sendAttachment(file, to, content) {
    const response = await window.ChatSocket.emitWithAck(
      cfg.SOCKET.EVENTS.SEND_ATTACHMENT,
      {
        // Your handler reads receiverId from data.to.
        to: to,
        url: file.url,
        name: file.name,
        size: file.size,
        mimetype: file.mimetype,
        conversationId: state.activeConversationId,
        // Null for attachment-only sends: no placeholder text bubble.
        content: content || null
      }
    );

    if (!response || response.success !== true) {
      throw new Error(extractErrorMessage(response));
    }
    return response.data;
  }

  /* Group messages use the backend's sendGroupmsg event. The current handler
   * accepts a single imgURL/videoURL string per message, so each uploaded
   * file gets its own emit. PDF attachments are not part of that event. */
  async function emitGroupMessage(payload) {
    const response = await window.ChatSocket.emitWithAck(
      cfg.SOCKET.EVENTS.SEND_GROUP_MESSAGE,
      payload
    );
    if (!response || response.success !== true) {
      throw new Error(extractErrorMessage(response));
    }
    if (response.data) handleGroupMessage({ data: response.data });
    return response.data;
  }

  async function sendGroupContent(content, files) {
    const mediaFiles = files.filter(function (file) {
      return !isPdfAttachment({ mimetype: file.type, name: file.name });
    });
    const pdfFiles = files.filter(function (file) {
      return isPdfAttachment({ mimetype: file.type, name: file.name });
    });

    if (pdfFiles.length) {
      throw new Error("Attachments are not supported in group chats yet.");
    }

    if (mediaFiles.length) {
      const uploaded = await uploadFiles(mediaFiles, content);
      const split = splitUploadUrls(uploaded.urls);
      const items = [];

      split.imgUrls.forEach(function (url) {
        items.push({ kind: "image", url: url });
      });
      split.videoUrls.forEach(function (url) {
        items.push({ kind: "video", url: url });
      });

      if (!items.length) {
        throw new Error("The uploaded files could not be attached.");
      }

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const caption =
          i === 0 ? uploaded.message || "" : "";
        const payload = {
          groupId: state.activeGroupId,
          content:
            caption ||
            (item.kind === "image" ? IMAGE_PLACEHOLDER : VIDEO_PLACEHOLDER)
        };

        if (item.kind === "image") payload.imgURL = item.url;
        else payload.videoURL = item.url;

        await emitGroupMessage(payload);
      }
      return;
    }

    await emitGroupMessage({ groupId: state.activeGroupId, content: content });
  }

  async function handleSend(event) {
    event.preventDefault();

    if (!state.activeContact || state.isSending) return;

    const content = els.messageInput.value.trim();
    const pendingFiles = state.pendingFiles;
    if (!content && !pendingFiles.length) return;

    if (!window.ChatSocket.isConnected()) {
      toast("You are offline. Reconnecting...", "error");
      return;
    }

    const previousValue = els.messageInput.value;
    const activeId = state.activeContact.id;

    state.isSending = true;
    els.messageInput.value = "";
    setPendingFiles([]);
    autoResizeInput();
    updateComposerState();

    try {
      if (state.activeGroupId) {
        await sendGroupContent(content, pendingFiles);
        els.messagesEmpty.hidden = true;
        return;
      }

      const mediaFiles = pendingFiles.filter(function (file) {
        return !isPdfAttachment({ mimetype: file.type, name: file.name });
      });
      const pdfFiles = pendingFiles.filter(function (file) {
        return isPdfAttachment({ mimetype: file.type, name: file.name });
      });

      // Images and videos keep using uploadimg + sendMessage: one bubble
      // per file, with the caption on the first one.
      if (mediaFiles.length) {
        const uploaded = await uploadFiles(mediaFiles, content);
        const split = splitUploadUrls(uploaded.urls);
        const items = [];
        split.imgUrls.forEach(function (url) {
          items.push({ kind: "image", url: url });
        });
        split.videoUrls.forEach(function (url) {
          items.push({ kind: "video", url: url });
        });

        if (!items.length) {
          throw new Error("The uploaded files could not be attached.");
        }

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const payload = { to: activeId };
          if (item.kind === "image") payload.imgUrl = [item.url];
          else payload.videoURL = [item.url];

          const caption = i === 0 ? uploaded.message : "";
          payload.content =
            caption ||
            (item.kind === "image" ? IMAGE_PLACEHOLDER : VIDEO_PLACEHOLDER);

          const response = await window.ChatSocket.emitWithAck(
            cfg.SOCKET.EVENTS.SEND_MESSAGE,
            payload
          );
          if (!response || response.success !== true) {
            throw new Error(extractErrorMessage(response));
          }
          if (response.data) handleIncoming({ data: response.data });
          else {
            upsertContact({
              id: activeId,
              lastMessage: payload.content,
              lastMessageAt: new Date().toISOString(),
              lastMessageBy: state.user.id
            });
            renderConversations();
          }
          rememberConversationId(response.data);
        }
      }

      // PDFs go through the new uploadAttachment API + SendAttachment event.
      if (pdfFiles.length) {
        const details = await uploadAttachments(pdfFiles);
        if (!details.length) throw new Error("The files could not be uploaded.");

        // The backend creates the conversation itself. The caption rides on
        // the first media bubble; a PDF-only send keeps content as null.
        const caption = mediaFiles.length ? "" : content;

        for (let i = 0; i < details.length; i++) {
          const file = details[i];
          const saved = await sendAttachment(file, activeId, caption);
          markAttachmentEcho(file.url);
          handleIncomingAttachment({
            _id: saved && saved._id,
            url: file.url,
            name: file.name,
            size: file.size,
            mimetype: file.mimetype,
            senderId: state.user.id,
            receiverId: activeId,
            content: saved && saved.content,
            conversationId: saved && (saved.conversationId || saved.ConversationId),
            createdAt: saved && saved.createdAt
          });
        }
      }

      // Text-only message.
      if (!mediaFiles.length && !pdfFiles.length) {
        const response = await window.ChatSocket.emitWithAck(
          cfg.SOCKET.EVENTS.SEND_MESSAGE,
          { to: activeId, content: content }
        );
        if (!response || response.success !== true) {
          throw new Error(extractErrorMessage(response));
        }
        if (response.data) handleIncoming({ data: response.data });
        else {
          upsertContact({
            id: activeId,
            lastMessage: content,
            lastMessageAt: new Date().toISOString(),
            lastMessageBy: state.user.id
          });
          renderConversations();
        }
        rememberConversationId(response.data);
      }

      els.messagesEmpty.hidden = true;
    } catch (error) {
      els.messageInput.value = previousValue;
      setPendingFiles(pendingFiles);
      autoResizeInput();
      toast(error.message || "Message could not be sent.", "error");
    } finally {
      state.isSending = false;
      updateComposerState();
      els.messageInput.focus();
    }
  }

  /* ------------------------------------------------------------------ */
  /* New conversation modal                                             */
  /* ------------------------------------------------------------------ */

  function openNewChatModal(prefillQuery) {
    if (!els.newChatModal) return;

    setModalAlert(els.newChatAlert, "");
    if (els.newChatResults) {
      els.newChatResults.hidden = true;
      els.newChatResults.innerHTML = "";
    }
    if (els.newChatSearch) {
      els.newChatSearch.value = prefillQuery || "";
      els.newChatSearch.disabled = false;
    }

    els.newChatModal.hidden = false;
    document.body.classList.add("modal-open");

    window.setTimeout(function () {
      if (els.newChatSearch) els.newChatSearch.focus();
    }, 30);

    if (prefillQuery && prefillQuery.trim().length >= 2) {
      runModalSearch();
    }
  }

  function closeNewChatModal() {
    if (!els.newChatModal) return;
    els.newChatModal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  function renderModalResults(users) {
    if (!els.newChatResults) return;

    els.newChatResults.innerHTML = "";
    els.newChatResults.hidden = users.length === 0;

    users.forEach(function (user) {
      els.newChatResults.appendChild(createSearchResultRow(user, pickModalUser));
    });
  }

  function pickModalUser(user) {
    rememberKnownUser(user);
    closeNewChatModal();
    openConversation({
      id: user.id,
      username: user.username,
      profilePic: user.profilePic || ""
    });
  }

  async function runModalSearch() {
    if (!cfg.ENDPOINTS.USER_SEARCH) {
      setModalAlert(els.newChatAlert, "No user search endpoint is configured.");
      return;
    }

    const query = ((els.newChatSearch && els.newChatSearch.value) || "").trim();
    if (query.length < 2) {
      setModalAlert(els.newChatAlert, "Type at least 2 characters of a username.");
      return;
    }

    setModalAlert(els.newChatAlert, "");
    if (els.newChatSearch) els.newChatSearch.disabled = true;
    state.modalResults = [];
    renderModalResults([]);
    if (els.newChatResults) {
      els.newChatResults.hidden = false;
      els.newChatResults.appendChild(createSearchNote("Searching…"));
    }

    try {
      const users = await fetchUsers(query);
      users.forEach(rememberKnownUser);
      state.modalResults = users;
      renderModalResults(users);

      if (users.length === 0) {
        setModalAlert(els.newChatAlert, "No users found for \"" + query + "\".");
      }
    } catch (error) {
      state.modalResults = [];
      renderModalResults([]);
      if (/user not found/i.test(String(error.message))) {
        setModalAlert(els.newChatAlert, "No users found for \"" + query + "\".");
      } else {
        setModalAlert(els.newChatAlert, error.message || "Search failed.");
      }
    } finally {
      if (els.newChatSearch) els.newChatSearch.disabled = false;
    }
  }

  function handleNewChatSubmit(event) {
    event.preventDefault();
    runModalSearch();
  }

  /* ------------------------------------------------------------------ */
  /* Group modal                                                        */
  /* ------------------------------------------------------------------ */

  const GROUP_PIC_HINT = "JPG, PNG, GIF or WebP. Use Upload photo when ready.";

  function clearPendingGroupPic(resetMessage) {
    state.pendingGroupPicFile = null;
    state.pendingGroupPicUrl = "";
    if (els.groupPicInput) els.groupPicInput.value = "";
    if (resetMessage !== false && els.groupPicStatus) {
      els.groupPicStatus.textContent = GROUP_PIC_HINT;
    }
  }

  function showGroupAvatar(group) {
    const source = group || state.activeContact || {};
    setAvatar(
      els.groupModalAvatar,
      source.username,
      source.id,
      state.pendingGroupPicUrl || source.profilePic || ""
    );
  }

  function updateGroupActionButtons() {
    const busy = state.groupSaving;
    const isRename = state.groupModalMode === "rename";

    if (els.groupSubmit) els.groupSubmit.disabled = busy;
    if (els.groupPhotoSubmit) {
      els.groupPhotoSubmit.hidden = !isRename;
      els.groupPhotoSubmit.disabled = busy || !state.pendingGroupPicFile;
    }
    if (els.changeGroupPicBtn) els.changeGroupPicBtn.disabled = busy;
    if (els.leaveGroupBtn) els.leaveGroupBtn.disabled = busy;
    document.querySelectorAll(".member-manage-kick").forEach(function (button) {
      button.disabled = busy;
    });
  }

  function setGroupSaving(active) {
    state.groupSaving = active;
    updateGroupActionButtons();
  }

  function openGroupModal(mode) {
    if (!els.groupModal) return;

    const isAdd = mode === "add";
    const isRename = mode === "rename";
    if ((isAdd || isRename) && !state.activeGroupId) {
      toast("Open a group first.", "error");
      return;
    }

    state.groupModalMode = isRename ? "rename" : isAdd ? "add" : "create";
    state.groupSelectedMembers = [];
    state.groupSearchResults = [];
    state.groupSearchToken += 1;
    window.clearTimeout(state.groupSearchTimer);
    clearPendingGroupPic();

    setModalAlert(els.groupAlert, "");

    if (els.groupPhotoRow) els.groupPhotoRow.hidden = !isRename;
    if (els.groupMembersManage) els.groupMembersManage.hidden = !isRename;
    if (els.groupMemberList) els.groupMemberList.innerHTML = "";
    if (isRename) {
      showGroupAvatar(state.activeContact);
      renderGroupMemberManagement();
    }
    if (els.groupNameField) els.groupNameField.hidden = isAdd;
    if (els.groupNameInput) {
      els.groupNameInput.value = isRename
        ? (state.activeContact && state.activeContact.username) || ""
        : "";
      els.groupNameInput.disabled = false;
    }
    if (els.groupMembersField) els.groupMembersField.hidden = isRename;
    if (els.groupMemberSearch) {
      els.groupMemberSearch.value = "";
      els.groupMemberSearch.disabled = isRename;
    }
    if (els.groupMemberResults) {
      els.groupMemberResults.hidden = true;
      els.groupMemberResults.innerHTML = "";
    }
    if (els.groupModalCopy) {
      els.groupModalCopy.textContent = isRename
        ? "Rename the group, manage members, or upload a new photo. Each saves independently."
        : isAdd
          ? "Search for users and pick the members you want to add. You are added as the group creator automatically."
          : "Give your new group a name, then add members.";
    }
    if (els.groupModalEyebrow) {
      els.groupModalEyebrow.textContent = isRename || isAdd ? "Group settings" : "New group";
    }
    if (els.groupModalTitle) {
      els.groupModalTitle.textContent = isRename
        ? "Edit group"
        : isAdd
          ? "Add members"
          : "Create a group";
    }
    if (els.groupSubmit) {
      els.groupSubmit.textContent = isRename
        ? "Save name"
        : isAdd
          ? "Add members"
          : "Create group";
      els.groupSubmit.disabled = false;
    }
    updateGroupActionButtons();

    renderSelectedGroupMembers();

    els.groupModal.hidden = false;
    document.body.classList.add("modal-open");

    window.setTimeout(function () {
      if (isAdd && els.groupMemberSearch) els.groupMemberSearch.focus();
      else if (els.groupNameInput) els.groupNameInput.focus();
    }, 30);
  }

  function closeGroupModal() {
    if (!els.groupModal) return;
    clearPendingGroupPic();
    updateGroupActionButtons();
    els.groupModal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  async function uploadGroupPicFile(groupId, file) {
    if (!cfg.ENDPOINTS.UPDATE_GROUP_PIC) {
      throw new Error("No group photo endpoint is configured.");
    }

    const form = new FormData();
    form.append("upload", file, file.name);

    const response = await fetch(
      cfg.BACKEND_URL + cfg.ENDPOINTS.UPDATE_GROUP_PIC + encodeURIComponent(groupId),
      {
        method: "PATCH",
        headers: { Authorization: window.Auth.getToken() },
        body: form
      }
    );

    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }

    const group = payload && payload.data ? payload.data : null;
    const url = group && (group.GroupPic || group.profilePic);

    if (!response.ok || !url) {
      throw new Error(
        payload && payload.message
          ? payload.message
          : "The group photo could not be uploaded."
      );
    }

    return String(url);
  }

  function handleGroupPicChange() {
    const input = els.groupPicInput;
    const file = input && input.files ? input.files[0] : null;
    if (!file) return;

    if (!/^image\//i.test(file.type || "")) {
      if (els.groupPicStatus) {
        els.groupPicStatus.textContent = "Choose a JPG, PNG, GIF or WebP image.";
      }
      input.value = "";
      return;
    }

    if (state.groupSaving) return;

    state.pendingGroupPicFile = file;
    state.pendingGroupPicUrl = "";
    updateGroupActionButtons();
    if (els.groupPicStatus) {
      els.groupPicStatus.textContent = "Photo selected. Upload it when you’re ready.";
    }

    if (window.FileReader) {
      const reader = new FileReader();
      reader.onload = function () {
        if (state.pendingGroupPicFile !== file) return;
        state.pendingGroupPicUrl = String(reader.result || "");
        showGroupAvatar(state.activeContact);
      };
      reader.onerror = function () {
        if (state.pendingGroupPicFile !== file) return;
        state.pendingGroupPicFile = null;
        updateGroupActionButtons();
        if (els.groupPicStatus) {
          els.groupPicStatus.textContent = "Could not preview that image.";
        }
      };
      reader.readAsDataURL(file);
    } else {
      showGroupAvatar(state.activeContact);
    }
  }

  async function saveGroupName() {
    if (state.groupSaving) return;

    const groupId = state.activeGroupId;
    const name = ((els.groupNameInput && els.groupNameInput.value) || "").trim();
    const currentName = (state.activeContact || {}).username || "";

    if (name.length < 2) {
      setModalAlert(els.groupAlert, "Enter a group name (at least 2 characters).");
      return;
    }
    if (name === currentName) {
      setModalAlert(els.groupAlert, "Group name is unchanged.", "success");
      return;
    }
    if (!groupId) {
      setModalAlert(els.groupAlert, "Open a group first.", "error");
      return;
    }
    if (!cfg.ENDPOINTS.UPDATE_GROUP) {
      setModalAlert(els.groupAlert, "No group update endpoint is configured.", "error");
      return;
    }

    setGroupSaving(true);
    setModalAlert(els.groupAlert, "");

    try {
      await window.Auth.apiFetch(
        cfg.ENDPOINTS.UPDATE_GROUP + encodeURIComponent(groupId),
        { method: "PATCH", body: { GroupName: name } }
      );

      // The handler returns the old document, so use the submitted name.
      const contact = findContact(groupId);
      if (contact) {
        contact.username = name;
        saveContacts();
      }
      if (state.activeContact && state.activeContact.id === groupId) {
        state.activeContact.username = name;
      }
      updateChatHeader();
      renderConversations();

      // Keep the modal open when a photo is still staged for its own upload.
      if (state.pendingGroupPicFile) {
        setModalAlert(
          els.groupAlert,
          "Group name updated. You can also upload the selected photo.",
          "success"
        );
      } else {
        closeGroupModal();
      }
      toast("Group name updated.", "success");
    } catch (error) {
      setModalAlert(
        els.groupAlert,
        error.message || "Could not update the group name.",
        "error"
      );
    } finally {
      setGroupSaving(false);
    }
  }

  async function saveGroupPhoto() {
    if (state.groupSaving) return;

    const groupId = state.activeGroupId;
    const file = state.pendingGroupPicFile;

    if (!groupId) {
      setModalAlert(els.groupAlert, "Open a group first.", "error");
      return;
    }
    if (!file) {
      setModalAlert(els.groupAlert, "Choose a photo first.", "success");
      return;
    }
    if (!cfg.ENDPOINTS.UPDATE_GROUP_PIC) {
      setModalAlert(els.groupAlert, "No group photo endpoint is configured.", "error");
      return;
    }

    setGroupSaving(true);
    setModalAlert(els.groupAlert, "Uploading photo…");
    if (els.groupPicStatus) els.groupPicStatus.textContent = "Uploading photo…";

    try {
      const url = await uploadGroupPicFile(groupId, file);
      const contact = findContact(groupId);
      if (contact) {
        contact.profilePic = url;
        saveContacts();
      }
      if (state.activeContact && state.activeContact.id === groupId) {
        state.activeContact.profilePic = url;
      }
      updateChatHeader();
      renderConversations();
      showGroupAvatar(state.activeContact);
      if (els.groupPicStatus) els.groupPicStatus.textContent = "Photo updated.";
      clearPendingGroupPic(false);

      const nameIsDirty =
        ((els.groupNameInput && els.groupNameInput.value) || "").trim() !==
        ((state.activeContact || {}).username || "");

      if (nameIsDirty) {
        setModalAlert(
          els.groupAlert,
          "Group photo updated. You can also save the name.",
          "success"
        );
      } else {
        closeGroupModal();
      }
      toast("Group photo updated.", "success");
    } catch (error) {
      setModalAlert(
        els.groupAlert,
        error.message || "Could not upload the group photo.",
        "error"
      );
      if (els.groupPicStatus) {
        els.groupPicStatus.textContent =
          error.message || "The group photo could not be uploaded.";
      }
    } finally {
      setGroupSaving(false);
    }
  }

  function renderSelectedGroupMembers() {
    if (!els.groupSelectedMembers) return;

    els.groupSelectedMembers.innerHTML = "";
    els.groupSelectedMembers.hidden = state.groupSelectedMembers.length === 0;

    state.groupSelectedMembers.forEach(function (user) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "selected-member";
      chip.title = "Remove " + user.username;
      chip.textContent = user.username + " ×";
      chip.addEventListener("click", function () {
        toggleGroupMember(user);
      });
      els.groupSelectedMembers.appendChild(chip);
    });
  }

  function renderGroupMemberManagement() {
    const list = els.groupMemberList;
    if (!list) return;

    list.innerHTML = "";
    const contact = state.activeContact || {};
    const members = Array.isArray(contact.members) ? contact.members : [];
    const canKick =
      idString(contact.createdBy || contact.CreatedBy) ===
      idString(state.user.id);

    if (!members.length) {
      const note = document.createElement("div");
      note.className = "search-note";
      note.textContent = "No members are loaded for this group yet.";
      list.appendChild(note);
      return;
    }

    members.forEach(function (rawId) {
      const id = idString(rawId);
      if (!id) return;

      const label = knownUsername(id) || labelForId(id);
      const row = document.createElement("div");
      row.className = "member-manage-row";
      row.appendChild(
        createAvatar(label, id, "avatar-sm", false, knownProfilePic(id))
      );

      const name = document.createElement("span");
      name.className = "member-manage-name";
      name.textContent = label;
      row.appendChild(name);

      if (canKick && id !== idString(state.user.id)) {
        const kick = document.createElement("button");
        kick.type = "button";
        kick.className = "member-manage-kick";
        kick.textContent = "Kick";
        kick.title = "Remove " + label + " from the group";
        kick.addEventListener("click", function () {
          kickGroupMember(id, label);
        });
        row.appendChild(kick);
      }

      list.appendChild(row);
    });
  }

  async function kickGroupMember(memberId, label) {
    const groupId = state.activeGroupId;
    if (!groupId || state.groupSaving) return;
    const confirmed = await askConfirm({
      eyebrow: "Remove member",
      title: "Remove " + label + "?",
      message: "This member will be removed from the group. They will lose access to its messages.",
      confirmLabel: "Remove member"
    });
    if (!confirmed) return;

    setGroupSaving(true);
    setModalAlert(els.groupAlert, "");

    try {
      const response = await window.ChatSocket.emitWithAck(
        cfg.SOCKET.EVENTS.KICK_USER,
        { groupId: groupId, userId: memberId }
      );
      if (!response || response.success !== true) {
        throw new Error(
          (response && response.message) || "Could not remove this member."
        );
      }

      const remove = function (contact) {
        if (contact && Array.isArray(contact.members)) {
          contact.members = contact.members.filter(function (id) {
            return idString(id) !== idString(memberId);
          });
        }
      };
      remove(findContact(groupId));
      remove(state.activeContact);
      saveContacts();
      renderGroupMemberManagement();
      updateChatHeader();
      setModalAlert(els.groupAlert, label + " was removed.", "success");
      toast("Member removed from the group.", "success");
    } catch (error) {
      setModalAlert(
        els.groupAlert,
        error.message || "Could not remove this member.",
        "error"
      );
    } finally {
      setGroupSaving(false);
    }
  }

  async function leaveGroup() {
    const groupId = state.activeGroupId;
    if (!groupId || state.groupSaving) return;
    const confirmed = await askConfirm({
      eyebrow: "Leave group",
      title: "Leave this group?",
      message: "You will lose access to this group and its messages.",
      confirmLabel: "Leave group"
    });
    if (!confirmed) return;

    setGroupSaving(true);
    setModalAlert(els.groupAlert, "");

    try {
      const response = await window.ChatSocket.emitWithAck(
        cfg.SOCKET.EVENTS.LEAVE_GROUP,
        { groupId: groupId }
      );
      if (!response || response.success !== true) {
        throw new Error(
          (response && response.message) || "Could not leave the group."
        );
      }

      closeActiveGroupChat();
      await loadServerConversations(true);
      toast("You left the group.", "success");
    } catch (error) {
      setModalAlert(
        els.groupAlert,
        error.message || "Could not leave the group.",
        "error"
      );
    } finally {
      setGroupSaving(false);
    }
  }

  function createGroupMemberRow(user) {
    const selected = state.groupSelectedMembers.some(function (member) {
      return member.id === user.id;
    });

    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "conversation-item user-result group-member-result" + (selected ? " selected" : "");
    button.setAttribute("aria-pressed", selected ? "true" : "false");

    button.appendChild(
      createAvatar(user.username, user.id, "avatar-md", false, user.profilePic)
    );

    const body = document.createElement("div");
    body.className = "conversation-body";

    const name = document.createElement("div");
    name.className = "conversation-name";
    name.textContent = user.username;

    const email = document.createElement("div");
    email.className = "conversation-preview";
    email.textContent = user.email || user.id;

    body.appendChild(name);
    body.appendChild(email);
    button.appendChild(body);

    const check = document.createElement("span");
    check.className = "member-check";
    check.textContent = selected ? "✓" : "+";
    button.appendChild(check);

    button.addEventListener("click", function () {
      toggleGroupMember(user);
    });
    return button;
  }

  function toggleGroupMember(user) {
    const index = state.groupSelectedMembers.findIndex(function (member) {
      return member.id === user.id;
    });
    if (index >= 0) state.groupSelectedMembers.splice(index, 1);
    else state.groupSelectedMembers.push(user);

    renderSelectedGroupMembers();
    renderGroupMemberResults(state.groupSearchResults);
  }

  function renderGroupMemberResults(users) {
    if (!els.groupMemberResults) return;

    state.groupSearchResults = users || [];
    els.groupMemberResults.innerHTML = "";
    els.groupMemberResults.hidden = state.groupSearchResults.length === 0;
    state.groupSearchResults.forEach(function (user) {
      els.groupMemberResults.appendChild(createGroupMemberRow(user));
    });
  }

  async function runGroupMemberSearch() {
    const query = ((els.groupMemberSearch && els.groupMemberSearch.value) || "").trim();
    if (query.length < 2) {
      setModalAlert(els.groupAlert, "Type at least 2 characters of a username.");
      renderGroupMemberResults([]);
      return;
    }

    const token = ++state.groupSearchToken;
    setModalAlert(els.groupAlert, "");
    if (els.groupMemberSearch) els.groupMemberSearch.disabled = true;
    if (els.groupMemberResults) {
      els.groupMemberResults.hidden = false;
      els.groupMemberResults.innerHTML = "";
      els.groupMemberResults.appendChild(createSearchNote("Searching…"));
    }

    try {
      const users = await fetchUsers(query);
      if (token !== state.groupSearchToken) return;
      users.forEach(rememberKnownUser);
      renderGroupMemberResults(users);
      if (!users.length) {
        setModalAlert(els.groupAlert, "No users found for \"" + query + "\".");
      }
    } catch (error) {
      if (token !== state.groupSearchToken) return;
      renderGroupMemberResults([]);
      setModalAlert(els.groupAlert, error.message || "Search failed.");
    } finally {
      if (token === state.groupSearchToken && els.groupMemberSearch) {
        els.groupMemberSearch.disabled = false;
      }
    }
  }

  function scheduleGroupMemberSearch() {
    window.clearTimeout(state.groupSearchTimer);
    state.groupSearchTimer = window.setTimeout(runGroupMemberSearch, 350);
  }

  async function handleGroupSubmit(event) {
    event.preventDefault();
    if (state.groupSaving) return;

    // Group settings has two separate actions, so the form submit only
    // handles the name. The photo has its own button.
    if (state.groupModalMode === "rename") {
      await saveGroupName();
      return;
    }

    const isAdd = state.groupModalMode === "add";
    const name = ((els.groupNameInput && els.groupNameInput.value) || "").trim();

    // The name field is hidden and cleared in "add members" mode, so only
    // validate it when a group is actually being created.
    if (!isAdd && name.length < 2) {
      setModalAlert(els.groupAlert, "Enter a group name (at least 2 characters).");
      return;
    }
    if (isAdd && !state.groupSelectedMembers.length) {
      setModalAlert(els.groupAlert, "Select at least one member to add.");
      return;
    }

    setGroupSaving(true);
    setModalAlert(els.groupAlert, "");

    try {
      let groupId = state.activeGroupId;

      if (!isAdd) {
        const created = await window.Auth.apiFetch(cfg.ENDPOINTS.CREATE_GROUP, {
          method: "POST",
          body: { GroupName: name }
        });
        groupId = idString(created && created.data && (created.data._id || created.data.id));
        if (!groupId) {
          throw new Error("The group was created, but its ID was not returned.");
        }
      }

      for (let i = 0; i < state.groupSelectedMembers.length; i++) {
        const member = state.groupSelectedMembers[i];
        const response = await window.ChatSocket.emitWithAck(
          cfg.SOCKET.EVENTS.ADD_MEMBER,
          { GroupId: groupId, memberId: member.id }
        );
        if (!response || response.success !== true) {
          throw new Error(
            (response && response.message) ||
              "Could not add " + (member.username || "this member") + "."
          );
        }
      }

      await loadServerConversations(true);
      if (state.activeGroupId) {
        state.activeContact = findContact(state.activeGroupId) || state.activeContact;
        updateChatHeader();
        renderConversations();
      }
      closeGroupModal();

      if (isAdd) {
        toast(
          state.groupSelectedMembers.length
            ? "Members added to the group."
            : "No members selected.",
          "success"
        );
      } else {
        const contact =
          findContact(groupId) ||
          {
            id: groupId,
            username: name,
            isGroup: true,
            members: [state.user.id].concat(
              state.groupSelectedMembers.map(function (member) {
                return member.id;
              })
            ),
            createdBy: state.user.id,
            conversationId: groupId
          };
        openGroup(contact);
        toast("Group created.", "success");
      }
    } catch (error) {
      setModalAlert(els.groupAlert, error.message || "Could not save the group.");
    } finally {
      setGroupSaving(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* My profile                                                         */
  /* ------------------------------------------------------------------ */

  function profilePicValue(profile) {
    return profile && (profile.ProfilePic || profile.profilePic)
      ? String(profile.ProfilePic || profile.profilePic)
      : "";
  }

  /* Accepts the profile shapes this backend actually returns:
   * { data: user }, { data: { user } }, { data: { upload: user } }, or a
   * bare user. Also normalizes Mongo's _id to the id used by the UI. */
  function normalizeProfileResponse(payload) {
    if (!payload) return null;

    let value = payload;
    if (payload.data && typeof payload.data === "object") {
      value = payload.data.user || payload.data.upload || payload.data;
    }

    if (!value || typeof value !== "object") return null;
    if (!value.username && !value.email && !value._id && !value.id) return null;

    return {
      id: idString(value.id || value._id),
      username: value.username || "",
      email: value.email || "",
      phoneNumber: value.phoneNumber || "",
      ProfilePic: profilePicValue(value),
      createdAt: value.createdAt || null,
      updatedAt: value.updatedAt || null
    };
  }

  function updateProfileFormState() {
    if (els.profileSubmit) {
      els.profileSubmit.disabled = state.profileLoading || state.profileSaving;
    }
    if (els.changePhotoBtn) {
      els.changePhotoBtn.disabled =
        state.profileLoading || state.profileSaving || state.profilePicUploading;
    }
  }

  const PROFILE_PIC_HINT = "JPG, PNG, GIF or WebP. Uploads when you save.";

  function clearPendingProfilePic(resetMessage) {
    state.pendingProfilePicFile = null;
    state.pendingProfilePicUrl = "";
    if (els.profilePicInput) els.profilePicInput.value = "";
    if (resetMessage !== false && els.profilePicStatus) {
      els.profilePicStatus.textContent = PROFILE_PIC_HINT;
    }
  }

  function showProfileAvatar(profile) {
    const source = profile || state.user || {};
    setAvatar(
      els.profileModalAvatar,
      source.username,
      source.id,
      state.pendingProfilePicUrl || profilePicValue(source)
    );
  }

  function fillProfileForm(profile) {
    if (!profile) return;

    if (els.profileUsername) els.profileUsername.value = profile.username || "";
    if (els.profileEmail) els.profileEmail.value = profile.email || "";
    if (els.profilePhone) els.profilePhone.value = profile.phoneNumber || "";
    showProfileAvatar(profile);
    state.profileFormDirty = false;
  }

  /* Applies an authoritative profile from GET /user/me or PATCH /user/me
   * to both the live UI and the local cache. */
  function applyMyProfile(profile, options) {
    if (!profile) return;

    const merged = window.Auth.saveCurrentProfile(profile);
    state.user = merged;
    updateProfile();

    // A background GET must not wipe out edits the user has already typed.
    if (!(options && options.skipForm)) {
      fillProfileForm(
        Object.assign({}, merged, {
          createdAt: profile.createdAt || merged.createdAt
        })
      );
    }
  }

  function openProfileModal() {
    if (!els.profileModal) return;

    clearPendingProfilePic();
    setModalAlert(els.profileAlert, "");
    fillProfileForm(state.user);
    els.profileModal.hidden = false;
    document.body.classList.add("modal-open");
    loadMyProfile();

    window.setTimeout(function () {
      if (els.profileUsername) els.profileUsername.focus();
    }, 30);
  }

  function closeProfileModal() {
    if (!els.profileModal) return;
    // Cancel discards both typed edits and a staged, not-yet-uploaded photo.
    clearPendingProfilePic();
    fillProfileForm(state.user);
    setModalAlert(els.profileAlert, "");
    els.profileModal.hidden = true;
    state.profileFormDirty = false;
    document.body.classList.remove("modal-open");
  }

  async function loadMyProfile(options) {
    const opts = options || {};

    if (!cfg.ENDPOINTS.MY_PROFILE) {
      if (!opts.silent) {
        setModalAlert(els.profileAlert, "No profile endpoint is configured.", "error");
      }
      return;
    }

    state.profileLoading = true;
    updateProfileFormState();

    try {
      const response = await window.Auth.apiFetch(cfg.ENDPOINTS.MY_PROFILE, {
        method: "GET",
        timeoutMs: 6000
      });
      const profile = normalizeProfileResponse(response);
      if (!profile) throw new Error("The server did not return your profile.");

      applyMyProfile(profile, {
        // A background load must not overwrite edits already typed in the modal.
        skipForm: opts.skipForm !== undefined ? opts.skipForm : state.profileFormDirty
      });
    } catch (error) {
      if (!opts.silent) {
        setModalAlert(
          els.profileAlert,
          error.message || "Could not load your profile.",
          "error"
        );
      } else {
        console.warn("Could not load your profile:", error.message);
      }
    } finally {
      state.profileLoading = false;
      updateProfileFormState();
    }
  }

  async function uploadProfilePicFile(file) {
    if (!cfg.ENDPOINTS.UPLOAD_PROFILE_PIC) {
      throw new Error("No profile photo endpoint is configured.");
    }

    const form = new FormData();
    form.append("upload", file, file.name);

    const response = await fetch(
      cfg.BACKEND_URL + cfg.ENDPOINTS.UPLOAD_PROFILE_PIC,
      {
        method: "POST",
        headers: { Authorization: window.Auth.getToken() },
        body: form
      }
    );

    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }

    const uploaded = normalizeProfileResponse(payload);
    const url = profilePicValue(uploaded);

    if (!response.ok || !url) {
      throw new Error(
        payload && payload.message
          ? payload.message
          : "The photo could not be uploaded."
      );
    }

    return url;
  }

  async function handleProfileSubmit(event) {
    event.preventDefault();

    if (state.profileSaving) return;

    const username = (els.profileUsername && els.profileUsername.value || "").trim();
    const email = (els.profileEmail && els.profileEmail.value || "").trim();
    const phoneNumber = (els.profilePhone && els.profilePhone.value || "").trim();

    if (username.length < 3 || username.length > 30) {
      setModalAlert(els.profileAlert, "Username must be between 3 and 30 characters.", "error");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setModalAlert(els.profileAlert, "Enter a valid email address.", "error");
      return;
    }
    if (!/^\+?[\d\s()\-]{7,20}$/.test(phoneNumber)) {
      setModalAlert(els.profileAlert, "Enter a valid phone number.", "error");
      return;
    }

    const changes = {};
    if (username !== (state.user.username || "")) changes.username = username;
    if (email !== (state.user.email || "")) changes.email = email;
    if (phoneNumber !== (state.user.phoneNumber || "")) {
      changes.phoneNumber = phoneNumber;
    }

    const pendingFile = state.pendingProfilePicFile;
    const hasDetailChanges = Object.keys(changes).length > 0;
    const hasPhoto = Boolean(pendingFile);

    if (!hasDetailChanges && !hasPhoto) {
      setModalAlert(els.profileAlert, "Nothing to save.", "success");
      return;
    }
    if (hasDetailChanges && !cfg.ENDPOINTS.UPDATE_MY_PROFILE) {
      setModalAlert(els.profileAlert, "No profile update endpoint is configured.", "error");
      return;
    }
    if (hasPhoto && !cfg.ENDPOINTS.UPLOAD_PROFILE_PIC) {
      setModalAlert(els.profileAlert, "No profile photo endpoint is configured.", "error");
      return;
    }

    state.profileSaving = true;
    updateProfileFormState();
    setModalAlert(els.profileAlert, "Saving changes…");

    try {
      let savedDetails = false;

      if (hasDetailChanges) {
        const response = await window.Auth.apiFetch(
          cfg.ENDPOINTS.UPDATE_MY_PROFILE,
          { method: "PATCH", body: changes }
        );
        const returned = normalizeProfileResponse(response);

        // Your update handler may return the document from before the update.
        // A 200 means the values we submitted were accepted, so keep them as
        // the authoritative display values even if the response is stale.
        const confirmed = {
          id: (returned && returned.id) || state.user.id,
          username:
            changes.username !== undefined
              ? changes.username
              : returned && returned.username
                ? returned.username
                : state.user.username,
          email:
            changes.email !== undefined
              ? changes.email
              : returned && returned.email
                ? returned.email
                : state.user.email,
          phoneNumber:
            changes.phoneNumber !== undefined
              ? changes.phoneNumber
              : returned && returned.phoneNumber
                ? returned.phoneNumber
                : state.user.phoneNumber,
          ProfilePic:
            (returned && returned.ProfilePic) || profilePicValue(state.user),
          createdAt: (returned && returned.createdAt) || null
        };

        applyMyProfile(confirmed);
        savedDetails = true;
      }

      if (hasPhoto) {
        setModalAlert(els.profileAlert, "Uploading photo…");
        if (els.profilePicStatus) els.profilePicStatus.textContent = "Uploading photo…";
        state.profilePicUploading = true;
        updateProfileFormState();

        try {
          const url = await uploadProfilePicFile(pendingFile);
          const merged = window.Auth.saveCurrentProfile({
            ...state.user,
            ProfilePic: url
          });
          state.user = merged;
          updateProfile();
          showProfileAvatar(merged);
          if (els.profilePicStatus) els.profilePicStatus.textContent = "Photo updated.";
          clearPendingProfilePic(false);
        } finally {
          state.profilePicUploading = false;
        }
      }

      setModalAlert(els.profileAlert, "Profile updated.", "success");
      toast(savedDetails ? "Profile updated." : "Profile photo updated.", "success");
    } catch (error) {
      setModalAlert(
        els.profileAlert,
        error.message || "Could not save your profile.",
        "error"
      );
      if (hasPhoto && els.profilePicStatus) {
        els.profilePicStatus.textContent =
          error.message || "The photo could not be uploaded.";
      }
    } finally {
      state.profilePicUploading = false;
      state.profileSaving = false;
      updateProfileFormState();
    }
  }

  function handleProfilePicChange() {
    const input = els.profilePicInput;
    const file = input && input.files ? input.files[0] : null;
    if (!file) return;

    if (!/^image\//i.test(file.type || "")) {
      if (els.profilePicStatus) {
        els.profilePicStatus.textContent = "Choose a JPG, PNG, GIF or WebP image.";
      }
      input.value = "";
      return;
    }

    if (state.profileSaving || state.profileLoading) return;

    // Stage the photo only. It is uploaded by Save, so Cancel can discard it.
    state.pendingProfilePicFile = file;
    state.pendingProfilePicUrl = "";
    state.profileFormDirty = true;
    if (els.profilePicStatus) {
      els.profilePicStatus.textContent = "Photo selected. Save changes to upload.";
    }

    if (window.FileReader) {
      const reader = new FileReader();
      reader.onload = function () {
        if (state.pendingProfilePicFile !== file) return;
        state.pendingProfilePicUrl = String(reader.result || "");
        showProfileAvatar(state.user);
      };
      reader.onerror = function () {
        if (state.pendingProfilePicFile !== file) return;
        state.pendingProfilePicFile = null;
        if (els.profilePicStatus) {
          els.profilePicStatus.textContent = "Could not preview that image.";
        }
      };
      reader.readAsDataURL(file);
    } else {
      showProfileAvatar(state.user);
    }
  }

  /* ------------------------------------------------------------------ */
  /* UI events                                                          */
  /* ------------------------------------------------------------------ */

  function bindUI() {
    if (els.searchInput) {
      els.searchInput.addEventListener("input", function () {
        state.searchQuery = els.searchInput.value;
        if (els.clearSearch) els.clearSearch.hidden = !state.searchQuery;
        scheduleSidebarSearch();
        renderConversations();
      });
    }

    if (els.clearSearch) {
      els.clearSearch.addEventListener("click", function () {
        els.searchInput.value = "";
        state.searchQuery = "";
        state.searchResults = [];
        state.searchState = "idle";
        window.clearTimeout(state.searchTimer);
        els.clearSearch.hidden = true;
        renderConversations();
        els.searchInput.focus();
      });
    }

    if (els.newChatBtn) {
      els.newChatBtn.addEventListener("click", function () {
        openNewChatModal();
      });
    }

    if (els.welcomeNewChat) {
      els.welcomeNewChat.addEventListener("click", function () {
        openNewChatModal();
      });
    }

    if (els.sidebarNewChat) {
      els.sidebarNewChat.addEventListener("click", function () {
        openNewChatModal();
      });
    }

    if (els.closeNewChat) {
      els.closeNewChat.addEventListener("click", closeNewChatModal);
    }

    if (els.newChatModal) {
      els.newChatModal.addEventListener("click", function (event) {
        if (event.target === els.newChatModal) closeNewChatModal();
      });
    }

    if (els.newChatForm) {
      els.newChatForm.addEventListener("submit", handleNewChatSubmit);
    }

    if (els.newGroupBtn) {
      els.newGroupBtn.addEventListener("click", function () {
        openGroupModal("create");
      });
    }

    if (els.addGroupMemberBtn) {
      els.addGroupMemberBtn.addEventListener("click", function () {
        openGroupModal("add");
      });
    }

    if (els.editGroupNameBtn) {
      els.editGroupNameBtn.addEventListener("click", function () {
        openGroupModal("rename");
      });
    }

    if (els.closeGroupModal) {
      els.closeGroupModal.addEventListener("click", closeGroupModal);
    }

    if (els.groupCancel) {
      els.groupCancel.addEventListener("click", closeGroupModal);
    }

    if (els.groupModal) {
      els.groupModal.addEventListener("click", function (event) {
        if (event.target === els.groupModal) closeGroupModal();
      });
    }

    if (els.groupForm) {
      els.groupForm.addEventListener("submit", handleGroupSubmit);
    }

    if (els.changeGroupPicBtn && els.groupPicInput) {
      els.changeGroupPicBtn.addEventListener("click", function () {
        els.groupPicInput.click();
      });
    }

    if (els.groupPicInput) {
      els.groupPicInput.addEventListener("change", handleGroupPicChange);
    }

    if (els.groupPhotoSubmit) {
      els.groupPhotoSubmit.addEventListener("click", saveGroupPhoto);
    }

    if (els.leaveGroupBtn) {
      els.leaveGroupBtn.addEventListener("click", leaveGroup);
    }

    if (els.groupMemberSearch) {
      els.groupMemberSearch.addEventListener("input", scheduleGroupMemberSearch);
      els.groupMemberSearch.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          window.clearTimeout(state.groupSearchTimer);
          runGroupMemberSearch();
        }
      });
    }

    if (els.openProfileBtn) {
      els.openProfileBtn.addEventListener("click", openProfileModal);
    }

    if (els.closeProfileModal) {
      els.closeProfileModal.addEventListener("click", closeProfileModal);
    }

    if (els.profileCancel) {
      els.profileCancel.addEventListener("click", closeProfileModal);
    }

    if (els.profileModal) {
      els.profileModal.addEventListener("click", function (event) {
        if (event.target === els.profileModal) closeProfileModal();
      });
    }

    if (els.profileForm) {
      els.profileForm.addEventListener("submit", handleProfileSubmit);
      Array.prototype.forEach.call(
        els.profileForm.querySelectorAll("input"),
        function (input) {
          input.addEventListener("input", function () {
            state.profileFormDirty = true;
          });
        }
      );
    }

    if (els.changePhotoBtn && els.profilePicInput) {
      els.changePhotoBtn.addEventListener("click", function () {
        els.profilePicInput.click();
      });
    }

    if (els.profilePicInput) {
      els.profilePicInput.addEventListener("change", handleProfilePicChange);
    }

    if (els.confirmOk) {
      els.confirmOk.addEventListener("click", function () {
        closeConfirm(true);
      });
    }
    if (els.confirmCancel) {
      els.confirmCancel.addEventListener("click", function () {
        closeConfirm(false);
      });
    }
    if (els.confirmClose) {
      els.confirmClose.addEventListener("click", function () {
        closeConfirm(false);
      });
    }
    if (els.confirmModal) {
      els.confirmModal.addEventListener("click", function (event) {
        if (event.target === els.confirmModal) closeConfirm(false);
      });
    }

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        closeReactionPicker();
        if (els.confirmModal && !els.confirmModal.hidden) {
          closeConfirm(false);
          return;
        }
        if (els.newChatModal && !els.newChatModal.hidden) closeNewChatModal();
        if (els.groupModal && !els.groupModal.hidden) closeGroupModal();
        if (els.profileModal && !els.profileModal.hidden) closeProfileModal();
      }
    });

    // Clicking anywhere outside the picker closes it.
    document.addEventListener("click", function (event) {
      if (reactionPicker && !reactionPicker.contains(event.target)) {
        closeReactionPicker();
      }
    });

    if (els.logoutBtn) {
      els.logoutBtn.addEventListener("click", function () {
        if (window.confirm("Log out of Echo?")) {
          window.Auth.logout();
        }
      });
    }

    if (els.mobileBackBtn) {
      els.mobileBackBtn.addEventListener("click", function () {
        document.body.classList.remove("chat-open");
      });
    }

    if (els.messageForm) {
      els.messageForm.addEventListener("submit", handleSend);
    }

    if (els.attachBtn && els.imageInput) {
      els.attachBtn.addEventListener("click", function () {
        if (!state.isSending) els.imageInput.click();
      });
      els.imageInput.addEventListener("change", handleFilesSelected);
    }

    if (els.removeAttachment) {
      els.removeAttachment.addEventListener("click", function () {
        setPendingFiles([]);
      });
    }

    if (els.messagesWrap) {
      els.messagesWrap.addEventListener(
        "scroll",
        function () {
          closeReactionPicker();
          updatePinnedToBottom();
        },
        { passive: true }
      );
    }

    if (els.messageInput) {
      els.messageInput.addEventListener("input", function () {
        autoResizeInput();
        updateComposerState();
      });

      els.messageInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (els.messageForm) els.messageForm.requestSubmit();
        }
      });
    }

    window.addEventListener("beforeunload", cleanup);
  }

  function cleanup() {
    state.unsubscribers.forEach(function (unsubscribe) {
      unsubscribe();
    });
    state.unsubscribers = [];
    stopConversationsPolling();
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.ChatSocket.disconnect();
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                               */
  /* ------------------------------------------------------------------ */

  function cacheElements() {
    [
      "conversationList",
      "conversationCount",
      "sidebarEmpty",
      "sidebarEmptyText",
      "searchInput",
      "clearSearch",
      "profileAvatar",
      "profileName",
      "profileStatusText",
      "profileStatusDot",
      "logoutBtn",
      "newChatBtn",
      "newGroupBtn",
      "editGroupNameBtn",
      "addGroupMemberBtn",
      "welcomeState",
      "welcomeNewChat",
      "sidebarNewChat",
      "chatView",
      "chatAvatar",
      "chatName",
      "chatStatusDot",
      "chatStatusText",
      "connectionPill",
      "messagesWrap",
      "messages",
      "messagesLoading",
      "messagesEmpty",
      "messageForm",
      "uploadStatus",
      "uploadStatusText",
      "messageInput",
      "sendBtn",
      "attachBtn",
      "imageInput",
      "attachmentChip",
      "attachmentName",
      "removeAttachment",
      "mobileBackBtn",
      "newChatModal",
      "newChatForm",
      "newChatSearch",
      "newChatResults",
      "newChatAlert",
      "closeNewChat",
      "groupModal",
      "groupForm",
      "groupModalEyebrow",
      "groupModalTitle",
      "groupModalCopy",
      "closeGroupModal",
      "groupCancel",
      "groupPhotoRow",
      "groupModalAvatar",
      "groupPicInput",
      "changeGroupPicBtn",
      "groupPicStatus",
      "groupPhotoSubmit",
      "groupNameField",
      "groupNameInput",
      "groupMembersField",
      "groupMemberSearch",
      "groupMemberResults",
      "groupSelectedMembers",
      "groupMembersManage",
      "groupMemberList",
      "leaveGroupBtn",
      "groupAlert",
      "groupSubmit",
      "openProfileBtn",
      "profileModal",
      "closeProfileModal",
      "profileModalAvatar",
      "profilePicInput",
      "changePhotoBtn",
      "profilePicStatus",
      "profileForm",
      "profileUsername",
      "profileEmail",
      "profilePhone",
      "profileAlert",
      "profileCancel",
      "profileSubmit",
      "confirmModal",
      "confirmEyebrow",
      "confirmTitle",
      "confirmMessage",
      "confirmOk",
      "confirmCancel",
      "confirmClose",
      "toast"
    ].forEach(function (id) {
      els[id] = document.getElementById(id);
    });
  }

  function init() {
    cacheElements();

    const user = window.Auth.requireAuth();
    if (!user) return;

    state.user = user;

    // The sidebar is server-authoritative: nothing renders until the server
    // list arrives. localStorage only feeds unread counts across reloads.
    state.unreadCache = {};
    loadContacts().forEach(function (contact) {
      state.unreadCache[contact.id] = contact.unread || 0;
    });
    state.contacts = [];

    updateProfile();
    renderConversations();
    bindUI();

    // Fetch the signed-in user's own photo on startup. Without this, the
    // profile-bar avatar stays empty until the profile modal is opened or a
    // conversation happens to include the user as a populated participant.
    loadMyProfile({ silent: true, skipForm: true });

    loadServerConversations(true);
    startConversationsPolling();

    document.addEventListener("visibilitychange", handleVisibilityChange);

    state.unsubscribers.push(
      window.ChatSocket.onConnection(function (info) {
        updateConnectionUI(info.state);
        if (info.state === "connected") loadServerConversations(false);
      })
    );

    state.unsubscribers.push(window.ChatSocket.onMessage(handleIncoming));

    state.unsubscribers.push(window.ChatSocket.onReact(applyIncomingReact));

    state.unsubscribers.push(
      window.ChatSocket.onAttachment(handleIncomingAttachment)
    );

    state.unsubscribers.push(window.ChatSocket.onGroupMessage(handleGroupMessage));

    state.unsubscribers.push(
      window.ChatSocket.onGroupMessages(handleGroupMessagesLoaded)
    );

    state.unsubscribers.push(
      window.ChatSocket.onUserLeftGroup(handleUserLeftGroup)
    );

    state.unsubscribers.push(
      window.ChatSocket.onGroupMemberAdded(handleGroupMemberAdded)
    );

    state.unsubscribers.push(window.ChatSocket.onGroupAdded(handleGroupAdded));

    state.unsubscribers.push(
      window.ChatSocket.onKickMember(handleKickMember)
    );

    state.unsubscribers.push(
      window.ChatSocket.onMessageDeleted(handleMessageDeleted)
    );

    state.unsubscribers.push(
      window.ChatSocket.onGroupMessageDeleted(handleMessageDeleted)
    );

    state.unsubscribers.push(
      window.ChatSocket.onConversations(handleConversationsEvent)
    );

    state.unsubscribers.push(
      window.ChatSocket.onStatus(function (payload) {
        if (!payload) return;
        setPresence(payload.userId, payload.online);
      })
    );

    try {
      const socket = window.ChatSocket.connect(window.Auth.getToken());
      updateConnectionUI(socket.connected ? "connected" : "connecting");
    } catch (error) {
      toast(error.message, "error");
      updateConnectionUI("error");
    }

    // Optional deep link: index.html?to=<userId>
    const params = new URLSearchParams(window.location.search);
    const to = (params.get("to") || "").toLowerCase();

    if (/^[a-f0-9]{24}$/.test(to) && to !== state.user.id) {
      const existing = findContact(to);
      openConversation({
        id: to,
        username: (existing && existing.username) || labelForId(to)
      });
    }
  }

  function boot() {
    if (document.body.getAttribute("data-page") !== "app") return;

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }

  boot();
})();
