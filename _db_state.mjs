import mongoose from "mongoose";

await mongoose.connect(
  "mongodb+srv://omarhatem:981975@cluster0.lmtm0cy.mongodb.net/chatting_App"
);

const users = await mongoose.connection.db
  .collection("users")
  .find({}, { projection: { username: 1 } })
  .toArray();
const conversations = await mongoose.connection.db
  .collection("conversations")
  .find({})
  .toArray();

console.log("USERS:");
users.forEach((u) => console.log(" ", u._id.toString(), u.username));
console.log("CONVERSATIONS:", conversations.length);
conversations.forEach((c) =>
  console.log(
    " ",
    c._id.toString(),
    "participants:",
    (c.participants || []).map(String).join(","),
    "| lastMessage:",
    c.lastMessage
  )
);

await mongoose.disconnect();
