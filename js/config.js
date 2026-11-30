/*
 * Echo Chat - frontend configuration
 *
 * Everything that talks to the backend is configured here.
 * The values below match the backend that is currently in this repository.
 *
 * IMPORTANT:
 * - Do not add "Bearer " to the token. This backend reads the raw JWT.
 * - Unknown backend endpoints are left as null on purpose. The UI will tell
 *   the user when a feature needs one of those endpoints.
 */

/*
 * Local pages talk to the local backend so new routes are available
 * immediately. Hosted pages keep using the deployed backend.
 * Endpoint paths below are appended to this base URL unchanged.
 */
const LOCAL_BACKEND = "http://localhost:2500";
const HOSTED_BACKEND = "https://echo-chatting.onrender.com";
const isLocalhost = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
const BACKEND_BASE_URL = isLocalhost ? LOCAL_BACKEND : HOSTED_BACKEND;

window.CHAT_CONFIG = {
  BACKEND_URL: BACKEND_BASE_URL,
  BACKEND_ORIGIN: BACKEND_BASE_URL,

  ENDPOINTS: {
    // Confirmed in src/auth/auth.controller.js
    SIGNUP: "/auth/signup",
    LOGIN: "/auth/login",

    /*
     * Backed by real endpoints in src/User/user.controller.js:
     * - GET /user/search?username=...      -> { users: [...] }
     * - GET /user/conversations            -> { data: [...] }
     * - GET /user/get/myprofile            -> { data: <safe profile> }
     * - PATCH /user/update/myprofile       -> { data: <safe profile> }
     */
    USER_SEARCH: "/user/search",
    CONVERSATIONS: "/user/conversations",
    MY_PROFILE: "/user/get/myprofile",
    UPDATE_MY_PROFILE: "/user/update/myprofile",
    UPLOAD_PROFILE_PIC: "/user/upload/profilpic",

    // Groups: POST { GroupName }, GET (no body).
    // Adding, kicking, leaving and deleting messages use socket events.
    // PATCH /user/update/group/:GroupId with JSON { GroupName }.
    CREATE_GROUP: "/user/create/group",
    USER_GROUPS: "/user/get/group",
    UPDATE_GROUP: "/user/update/group/",
    // PATCH multipart/form-data, field "upload", returns { data: group }.
    UPDATE_GROUP_PIC: "/user/update/groupPic/",

    // POST multipart/form-data, field "img" (+ optional "body" text field).
    // Returns { data: { imgUrl, message } }.
    UPLOAD_IMG: "/user/uploadimg",

    // POST /user/reactmsg/:messageId with JSON { react: "LOVE"|"HAHA"|"LIKE"|"ANGRY" }.
    // Toggle semantics: an existing react is cleared, otherwise it is set.
    // Returns { data: <updated message doc> }.
    REACT_MSG: "/user/reactmsg/",

    // Same toggle semantics for group messages: POST { react } and the
    // backend relays it through the reactGroupMsg socket event.
    GROUP_REACT_MSG: "/user/react/groupmsg/",

    // POST multipart/form-data, field "attachments". Returns
    // { data: [{ name, size, type, url }] }.
    UPLOAD_ATTACHMENT: "/user/uploadAttachment"
  },

  SOCKET: {
    // Browser WebSockets cannot set handshake headers, so we stay on polling.
    // The backend reads socket.handshake.headers.authorization.
    TRANSPORTS: ["polling"],

    EVENTS: {
      // Confirmed in src/socket/chat.js
      LOAD_MESSAGES: "loadMessage",
      SEND_MESSAGE: "sendMessage",

      // The request says the backend uses "recieveMessage".
      RECEIVE_MESSAGE: "recieveMessage",

      // The backend in this repository actually emits "receiveMessage".
      // We listen to both spellings so the app works either way.
      RECEIVE_MESSAGE_ACTUAL: "receiveMessage",

      // Sent to the sender's and receiver's personal rooms on every message.
      // Used to add/update sidebar conversations in real time.
      CONVERSATIONS_UPDATED: "getconvo",

      // Reactions: the frontend emits "reactMsg" (after the HTTP toggle has
      // persisted the reaction) and the backend relays "receiveReact" to the
      // conversation room so both sides update in real time.
      SEND_REACT: "reactMsg",
      SEND_GROUP_REACT: "reactGroupMsg",
      RECEIVE_REACT: "receiveReact",

      // Attachments: the frontend uploads through /user/uploadAttachment,
      // then emits SendAttachment with the file details + conversationId.
      // The backend relays receiveAttachment to the conversation room.
      SEND_ATTACHMENT: "SendAttachment",
      RECEIVE_ATTACHMENT: "receiveAttachment",

      // Groups (note the backend's "recieve" spelling).
      LOAD_GROUP_MESSAGES: "loadGroupMessages",
      SEND_GROUP_MESSAGE: "sendGroupmsg",
      RECEIVE_GROUP_MESSAGES: "recieveloadedmsg",
      RECEIVE_GROUP_MESSAGE: "recievegroupmsg",
      RECEIVE_GROUP_MESSAGE_DIRECT: "recievegroupmessage",

      // Leaving a group is a socket action. The backend removes the member and
      // broadcasts userLeftGroup to the group room before acknowledging.
      LEAVE_GROUP: "leaveGroup",
      USER_LEFT_GROUP: "userLeftGroup",

      // Group membership changes (also socket actions).
      ADD_MEMBER: "AddMember",
      KICK_USER: "kickUser",
      GROUP_ADDED: "groupAdded",
      GROUP_MEMBER_ADDED: "groupMemberAdded",
      KICK_MEMBER: "kickMember",

      // Message deletion (also socket actions).
      DELETE_MESSAGE: "deleteMessage",
      DELETE_GROUP_MESSAGE: "deleteGroupMessage",
      MESSAGE_DELETED: "deletedmessage",
      GROUP_MESSAGE_DELETED: "messageIsdeleted",

      // Presence is driven by src/socket/connected.users.js on the backend.
      // It emits userOnline / userOffline, plus the current list on connect.
      USER_ONLINE_STATUS: "userOnlineStatus",
      USER_ONLINE: "userOnline",
      USER_OFFLINE: "userOffline",
      ONLINE_USERS: "onlineUsers"
    }
  },

  STORAGE: {
    ACCESS_TOKEN: "accessToken",
    PROFILE: "echo.profile.v1",
    CONTACTS: "echo.contacts.v1",
    KNOWN_USERS: "echo.knownUsers.v1"
  },

  APP: {
    NAME: "Echo",

    /*
     * The sidebar updates in real time through the "getconvo" socket event
     * (sent to each user's personal room). No polling needed. A refetch of
     * GET /user/conversations still happens when the tab regains focus.
     */
  }
};
