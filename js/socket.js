/*
 * Echo Chat - Socket.IO connection
 *
 * There is exactly ONE socket connection for the whole app.
 * Selecting a conversation never creates another connection.
 */

(function () {
  "use strict";

  const cfg = window.CHAT_CONFIG;
  let socket = null;

  const messageHandlers = new Set();
  const statusHandlers = new Set();
  const connectionHandlers = new Set();
  const conversationsHandlers = new Set();
  const reactHandlers = new Set();
  const attachmentHandlers = new Set();
  const groupMessageHandlers = new Set();
  const groupLoadedHandlers = new Set();
  const groupLeftHandlers = new Set();
  const groupMemberAddedHandlers = new Set();
  const groupAddedHandlers = new Set();
  const kickHandlers = new Set();
  const messageDeletedHandlers = new Set();
  const groupMessageDeletedHandlers = new Set();

  function notify(handlers, payload) {
    handlers.forEach(function (handler) {
      try {
        handler(payload);
      } catch (error) {
        console.error("Socket handler failed:", error);
      }
    });
  }

  function isAuthError(error) {
    const message = String((error && error.message) || "");
    return /token|jwt|unauthorized|user not found|authentication/i.test(message);
  }

  // The backend emits { userId, Online } on userOnline / userOffline.
  // Normalize it to { userId, online } for every UI status handler.
  function presencePayload(payload, fallbackOnline) {
    if (!payload) return null;
    const id = payload.userId || payload.id || payload._id;
    if (!id) return null;
    const raw = payload.Online === undefined ? payload.online : payload.Online;
    return {
      userId: String(id),
      online: raw === undefined ? fallbackOnline : Boolean(raw)
    };
  }

  function connect(token) {
    // Reuse the existing connection.
    if (socket) return socket;

    if (!window.io) {
      throw new Error("Socket.IO client did not load. Check the CDN script in index.html.");
    }

    socket = window.io(cfg.BACKEND_URL, {
      // Browser WebSockets cannot set handshake headers.
      // Long-polling lets us send the authorization header.
      transports: cfg.SOCKET.TRANSPORTS,

      // The backend reads socket.handshake.headers.authorization.
      // The token is sent directly, without "Bearer ".
      extraHeaders: {
        authorization: token
      },

      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 800,
      reconnectionDelayMax: 5000,
      timeout: 12000
    });

    socket.on("connect", function () {
      notify(connectionHandlers, { state: "connected" });
    });

    socket.on("disconnect", function (reason) {
      notify(connectionHandlers, { state: "disconnected", reason: reason });
    });

    socket.on("connect_error", function (error) {
      const message = (error && error.message) || "Connection failed.";
      notify(connectionHandlers, { state: "error", message: message });

      if (isAuthError(error)) {
        window.Auth.handleSocketAuthFailure(
          "Your session is no longer valid. Please log in again."
        );
      }
    });

    socket.io.on("reconnect_attempt", function (attempt) {
      notify(connectionHandlers, { state: "reconnecting", attempt: attempt });
    });

    socket.io.on("reconnect_failed", function () {
      notify(connectionHandlers, { state: "failed" });
    });

    function handleIncoming(response) {
      notify(messageHandlers, response);
    }

    // Listen to both spellings:
    // - "recieveMessage" from the brief
    // - "receiveMessage" from the current backend source
    socket.on(cfg.SOCKET.EVENTS.RECEIVE_MESSAGE, handleIncoming);

    if (cfg.SOCKET.EVENTS.RECEIVE_MESSAGE_ACTUAL !== cfg.SOCKET.EVENTS.RECEIVE_MESSAGE) {
      socket.on(cfg.SOCKET.EVENTS.RECEIVE_MESSAGE_ACTUAL, handleIncoming);
    }

    socket.on(cfg.SOCKET.EVENTS.USER_ONLINE_STATUS, function (payload) {
      notify(statusHandlers, payload);
    });

    // Live presence from connected.users.js on the backend.
    socket.on(cfg.SOCKET.EVENTS.USER_ONLINE, function (payload) {
      const presence = presencePayload(payload, true);
      if (presence) notify(statusHandlers, presence);
    });

    socket.on(cfg.SOCKET.EVENTS.USER_OFFLINE, function (payload) {
      const presence = presencePayload(payload, false);
      if (presence) notify(statusHandlers, presence);
    });

    // Sent once when this socket connects, so users who were already online
    // show as online immediately instead of waiting for their next toggle.
    socket.on(cfg.SOCKET.EVENTS.ONLINE_USERS, function (payload) {
      const ids = payload && (payload.userIds || payload.users);
      if (!Array.isArray(ids)) return;
      ids.forEach(function (entry) {
        const id = entry && entry.userId ? entry.userId : entry;
        if (!id) return;
        notify(statusHandlers, { userId: String(id), online: true });
      });
    });

    // Sent to the personal room of both the sender and the receiver on every
    // message. Drives real-time sidebar updates, including first-time chats.
    socket.on(cfg.SOCKET.EVENTS.CONVERSATIONS_UPDATED, function (payload) {
      notify(conversationsHandlers, payload);
    });

    // Relayed by the backend to the conversation room after a reactMsg emit:
    // { messageId, react, ConversationId }. Drives live reaction badges.
    socket.on(cfg.SOCKET.EVENTS.RECEIVE_REACT, function (payload) {
      notify(reactHandlers, payload);
    });

    // File details relayed by the backend after a SendAttachment emit:
    // { url, name, size, mimetype, conversationId }.
    socket.on(cfg.SOCKET.EVENTS.RECEIVE_ATTACHMENT, function (payload) {
      notify(attachmentHandlers, payload);
    });

    // Group messages arrive as bare message documents on two event names:
    // the group room ("recievegroupmsg") and each member's personal room.
    const handleGroupMessage = function (payload) {
      notify(groupMessageHandlers, payload);
    };
    socket.on(cfg.SOCKET.EVENTS.RECEIVE_GROUP_MESSAGE, handleGroupMessage);
    socket.on(
      cfg.SOCKET.EVENTS.RECEIVE_GROUP_MESSAGE_DIRECT,
      handleGroupMessage
    );

    // Bare array of messages, emitted to the caller's personal room when
    // loadGroupMessages is handled. The ack also carries the same array.
    socket.on(cfg.SOCKET.EVENTS.RECEIVE_GROUP_MESSAGES, function (payload) {
      notify(groupLoadedHandlers, payload);
    });

    // Broadcast to the group room after a member leaves:
    // { userId, groupId, usrername }.
    socket.on(cfg.SOCKET.EVENTS.USER_LEFT_GROUP, function (payload) {
      notify(groupLeftHandlers, payload);
    });

    // Membership changes: { groupId, userId, username }.
    socket.on(cfg.SOCKET.EVENTS.GROUP_MEMBER_ADDED, function (payload) {
      notify(groupMemberAddedHandlers, payload);
    });
    socket.on(cfg.SOCKET.EVENTS.KICK_MEMBER, function (payload) {
      notify(kickHandlers, payload);
    });

    // Sent to the added member's personal room so their sidebar updates
    // without waiting for the periodic conversation refresh.
    socket.on(cfg.SOCKET.EVENTS.GROUP_ADDED, function (payload) {
      notify(groupAddedHandlers, payload);
    });

    // { messageId, ConversationId | groupId, deletedBy }.
    socket.on(cfg.SOCKET.EVENTS.MESSAGE_DELETED, function (payload) {
      notify(messageDeletedHandlers, payload);
    });
    socket.on(cfg.SOCKET.EVENTS.GROUP_MESSAGE_DELETED, function (payload) {
      notify(groupMessageDeletedHandlers, payload);
    });

    return socket;
  }

  function waitForConnection(timeoutMs) {
    if (socket && socket.connected) return Promise.resolve();

    return new Promise(function (resolve, reject) {
      if (!socket) {
        reject(new Error("Socket is not initialized."));
        return;
      }

      let finished = false;

      function cleanup() {
        if (!socket) return;
        socket.off("connect", onConnect);
        socket.off("connect_error", onError);
        window.clearTimeout(timer);
      }

      function onConnect() {
        if (finished) return;
        finished = true;
        cleanup();
        resolve();
      }

      function onError(error) {
        if (finished) return;
        finished = true;
        cleanup();
        reject(new Error((error && error.message) || "Could not connect to the chat server."));
      }

      const timer = window.setTimeout(function () {
        if (finished) return;
        finished = true;
        cleanup();
        reject(new Error("Connection timed out. Check that the backend is running."));
      }, timeoutMs || 12000);

      socket.on("connect", onConnect);
      socket.on("connect_error", onError);
    });
  }

  async function emitWithAck(eventName, payload) {
    if (!socket) throw new Error("Socket is not initialized.");

    if (!socket.connected) {
      try {
        await waitForConnection(12000);
      } catch (error) {
        throw new Error("Not connected to the chat server. Please wait a moment and try again.");
      }
    }

    return new Promise(function (resolve, reject) {
      socket.timeout(15000).emit(eventName, payload, function (error, response) {
        if (error) {
          reject(new Error("The server did not respond. Please try again."));
          return;
        }
        resolve(response);
      });
    });
  }

  function onMessage(handler) {
    messageHandlers.add(handler);
    return function () {
      messageHandlers.delete(handler);
    };
  }

  function onStatus(handler) {
    statusHandlers.add(handler);
    return function () {
      statusHandlers.delete(handler);
    };
  }

  function onConversations(handler) {
    conversationsHandlers.add(handler);
    return function () {
      conversationsHandlers.delete(handler);
    };
  }

  function onReact(handler) {
    reactHandlers.add(handler);
    return function () {
      reactHandlers.delete(handler);
    };
  }

  function onAttachment(handler) {
    attachmentHandlers.add(handler);
    return function () {
      attachmentHandlers.delete(handler);
    };
  }

  function onGroupMessage(handler) {
    groupMessageHandlers.add(handler);
    return function () {
      groupMessageHandlers.delete(handler);
    };
  }

  function onGroupMessages(handler) {
    groupLoadedHandlers.add(handler);
    return function () {
      groupLoadedHandlers.delete(handler);
    };
  }

  function onUserLeftGroup(handler) {
    groupLeftHandlers.add(handler);
    return function () {
      groupLeftHandlers.delete(handler);
    };
  }

  function onGroupMemberAdded(handler) {
    groupMemberAddedHandlers.add(handler);
    return function () {
      groupMemberAddedHandlers.delete(handler);
    };
  }

  function onGroupAdded(handler) {
    groupAddedHandlers.add(handler);
    return function () {
      groupAddedHandlers.delete(handler);
    };
  }

  function onKickMember(handler) {
    kickHandlers.add(handler);
    return function () {
      kickHandlers.delete(handler);
    };
  }

  function onMessageDeleted(handler) {
    messageDeletedHandlers.add(handler);
    return function () {
      messageDeletedHandlers.delete(handler);
    };
  }

  function onGroupMessageDeleted(handler) {
    groupMessageDeletedHandlers.add(handler);
    return function () {
      groupMessageDeletedHandlers.delete(handler);
    };
  }

  function onConnection(handler) {
    connectionHandlers.add(handler);
    return function () {
      connectionHandlers.delete(handler);
    };
  }

  function disconnect() {
    if (socket) {
      socket.removeAllListeners();
      socket.io.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    messageHandlers.clear();
    statusHandlers.clear();
    connectionHandlers.clear();
    conversationsHandlers.clear();
    reactHandlers.clear();
    attachmentHandlers.clear();
    groupMessageHandlers.clear();
    groupLoadedHandlers.clear();
    groupLeftHandlers.clear();
    groupMemberAddedHandlers.clear();
    groupAddedHandlers.clear();
    kickHandlers.clear();
    messageDeletedHandlers.clear();
    groupMessageDeletedHandlers.clear();
  }

  function isConnected() {
    return Boolean(socket && socket.connected);
  }

  window.ChatSocket = {
    connect: connect,
    disconnect: disconnect,
    emitWithAck: emitWithAck,
    getSocket: function () {
      return socket;
    },
    isConnected: isConnected,
    onConnection: onConnection,
    onConversations: onConversations,
    onMessage: onMessage,
    onReact: onReact,
    onAttachment: onAttachment,
    onGroupMessage: onGroupMessage,
    onGroupMessages: onGroupMessages,
    onUserLeftGroup: onUserLeftGroup,
    onGroupMemberAdded: onGroupMemberAdded,
    onGroupAdded: onGroupAdded,
    onKickMember: onKickMember,
    onMessageDeleted: onMessageDeleted,
    onGroupMessageDeleted: onGroupMessageDeleted,
    onStatus: onStatus
  };
})();
