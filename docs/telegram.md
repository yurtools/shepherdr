# Telegram

Open **Shepherdr Settings → Telegram** for Everywhere or **Space settings → Telegram** for an individual space. Telegram starts off. An enabled space can use its own bot and destination or inherit either field from Everywhere. Choose Off for a space to exclude it from the Everywhere destination.

Create a bot with [BotFather](https://t.me/BotFather) and enter its token. For a private chat, open the bot and send `/start` first. For a channel, add the bot as an administrator with permission to post. Enter the destination's numeric chat ID, including the minus sign in a channel ID. The bot's `getUpdates` response identifies the destination as `message.chat.id` or `channel_post.chat.id`. Use a bot dedicated to Shepherdr as the same bot cannot use both polling and a webhook. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)

Telegram comes from the same machine that serves Shepherdr. Bot tokens are masked in Settings and stored there in a private service file. Moving the service to another machine requires configuring Telegram there. Every user who can publish as a configured channel can send its commands, and its subscribers can read the responses and updates. A private chat accepts commands from its own user.

## Open the Mini App

1. In **Telegram** settings, set **Mini App user ID** to the numeric Telegram user ID allowed to operate this destination. For a private chat, enter its user's ID. For a channel, enter the individual operator's ID. A space can inherit the operator for the same bot and destination or set its own.
2. In [BotFather](https://t.me/BotFather), configure the bot's main Mini App URL as the serving machine's private Shepherdr HTTPS URL with `/telegram.html` appended, for example the usual Shepherdr URL ending in `/shepherdr/telegram.html`. The phone running Telegram needs access to the same private network and the Shepherdr owner must be signed in. [Telegram Mini Apps](https://core.telegram.org/bots/webapps#launching-the-main-mini-app)
3. Open the bot's Mini App or send `/app` for its launch link. Sign-in is checked against both the Shepherdr owner's existing private connection and Telegram's signed user identity.

**Inbox** shows blockers, pending questions, and reviewable tasks and plans. Open the evidence before accepting a plan or merge. Eligible stopped tasks can be resumed, and eligible tasks can be marked done. **Features** shows the main Assistant, Features with unfinished tasks, and Features with observed output since the destination last started following. Open a conversation to give more instructions or exchange files. **Activity** shows recent work, and **Editor** requests a screenshot for an allowed destination.

With a Mini App user configured, `/on` pushes questions and work ready for review with a link to the item. Routine progress and replies are visible inside the Mini App. `/off` pauses these alerts and leaves the Mini App available on demand.

## Work from Telegram

Send `/start` for the bot menu. Tap a button to copy the command, then paste it into Telegram and send it. Status and Agents show a **With** button for each conversation on the current page. Questions, reviews, and files include buttons for their next action. Opening a plan delivers the current revision before showing the acceptance command. Item messages include their space and conversation or Feature.

To start a Feature from Telegram, send `/new` in a private chat and choose a local space. Tap the space button, paste the command, append the Feature name, and send it. Shepherdr uses the running IDE on its serving machine to start the Feature, with the space's configured Feature agent. The response gives you a **With** button.

When you send `/with AGENT`, plain messages and attachments in that private chat go to the selected conversation. The opening message includes the dialog controls. Later messages have an **Exit** button. The chat automatically receives new replies, questions, and progress from that conversation alone, even with the general feed paused. Use `/tail` or `/tail N` to replay that agent’s recent messages in one response and keep the dialog open. Long replays arrive as one text file. `/with` switches conversations. `/quit`, `/exit`, and the remaining slash commands leave the dialog before they run. If the general feed was on, it resumes with new updates when you leave.

| Command | What it does |
| --- | --- |
| `/app` | Opens the configured Shepherdr Mini App. |
| `/on`, `/off` | Start or pause automatic updates for this bot and chat. |
| `/updates` | Shows up to six recent conversation updates as separate messages, with download buttons for shared files. |
| `/status` | Shows running conversations with selection buttons, active tasks, and counts for questions and reviews. |
| `/agents` | Lists running Assistants and Features with buttons for talking to them or sending one message. |
| `/with AGENT` | Opens a dialog for plain private messages and attachments. `/use` is an alias. |
| `/tail [N]` | Resends the last 10 available messages from the selected agent. Set a count from 1 to 40. |
| `/quit`, `/exit` | Leave the current dialog. |
| `/new` | Choose a local space and create a Feature. |
| `/send AGENT MESSAGE` | Sends text to that conversation. Use the command in an attachment caption to send the attachment there too. A channel requires this command for ordinary messages and attachments. |
| `/questions`, `/question QUESTION` | Lists waiting questions and opens a specific question or CLI plan with its choices. |
| `/answer QUESTION ANSWER` | Replies with an option number or custom text where the question allows it. Use commas for multiple selections and a pipe between parts. Read a CLI plan with `/question` before approving it. |
| `/ready`, `/review TASK` | Lists tasks and plans awaiting acceptance and shows the evidence for a specific revision. Long plans arrive as documents. |
| `/accept CODE` | Accepts the revision shown by `/review`. The code expires in ten minutes, and changed evidence needs a new review. |
| `/files`, `/file FILE` | Lists recent images and documents posted by Assistants and downloads a selected file. |
| `/screenshot` | Sends a PNG of the editor on the serving machine when full editor screenshots are enabled and the editor is open. |

Telegram starts in on-demand mode. For destinations that use bot commands alone, `/on` pushes new questions, Feature and task progress, and Assistant replies from routed spaces. Send `/off` to pause those updates. The choice is saved for this bot and chat. Resuming starts with new conversation messages, and the rest of the commands work in either mode. Use `/help` for the command list. Execution-permission and secret prompts remain in the IDE.

Open **Settings → Telegram → Message log** at the Everywhere level to check which Telegram messages reached Shepherdr. Incoming entries show whether the sender was admitted or ignored, with the reported Telegram IDs and a reason for ignored messages. Admitted means the message passed the sender and destination checks. Successful outgoing text is logged separately. The local log keeps up to 100 ignored and 100 other entries from the last seven days. It stores previews of admitted and sent messages, with bot tokens and acceptance codes hidden. Ignored message content, attachment names, and attachment contents are excluded.

Incoming Telegram files can be up to 20 MB. File downloads from Shepherdr cover recent images and supported documents in the posting agent's local project folder. A linked conversation follows the existing Shepherdr connection and authorization rules. The screenshot setting grants access to the **whole editor window**, including any other spaces or apps visible inside it. A space that selects a different destination needs its own screenshot opt-in.
