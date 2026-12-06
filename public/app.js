const socket = io();

const elements = {
    lobby: document.getElementById("lobby"),
    room: document.getElementById("room"),
    roomForm: document.getElementById("roomForm"),
    playerName: document.getElementById("playerName"),
    roomId: document.getElementById("roomIdInput"),
    password: document.getElementById("roomPassInput"),
    roomCode: document.getElementById("displayRoomCode"),
    playersList: document.getElementById("playersList"),
    playerCount: document.getElementById("playerCount"),
    startBtn: document.getElementById("startBtn"),
    waitingMsg: document.getElementById("waitingMsg"),
    gamePanel: document.getElementById("gamePanel"),
    phaseEyebrow: document.getElementById("phaseEyebrow"),
    phaseTitle: document.getElementById("phaseTitle"),
    dayBadge: document.getElementById("dayBadge"),
    roleCard: document.getElementById("roleCard"),
    roleIcon: document.getElementById("roleIcon"),
    roleName: document.getElementById("roleName"),
    roleHint: document.getElementById("roleHint"),
    phaseMessage: document.getElementById("phaseMessage"),
    nightControls: document.getElementById("nightControls"),
    nightTarget: document.getElementById("nightTarget"),
    nightActionBtn: document.getElementById("nightActionBtn"),
    nightActionStatus: document.getElementById("nightActionStatus"),
    dayControls: document.getElementById("dayControls"),
    chatMessages: document.getElementById("chatMessages"),
    chatForm: document.getElementById("chatForm"),
    chatInput: document.getElementById("chatInput"),
    startVotingBtn: document.getElementById("startVotingBtn"),
    votingControls: document.getElementById("votingControls"),
    voteProgress: document.getElementById("voteProgress"),
    votingList: document.getElementById("votingList"),
    skipVoteBtn: document.getElementById("skipVoteBtn"),
    deadNotice: document.getElementById("deadNotice"),
    gameOverBanner: document.getElementById("gameOverBanner"),
    toast: document.getElementById("toast"),
};

let roomCode = "";
let state = null;
let role = "";
let mafiaAllyIds = [];
let mafiaAllyNames = [];
let hasVoted = false;
let hasActed = false;
let lastPhase = "";
let toastTimer;

function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elements.toast.classList.add("hidden"), 3500);
}

function validForm() {
    const name = elements.playerName.value.trim();
    const id = elements.roomId.value.trim();
    const password = elements.password.value;
    if (!name || !id || password.length < 4) {
        showToast("Ism, xona ID va kamida 4 belgili parolni kiriting.");
        return false;
    }
    if (name.length > 24 || id.length > 16) {
        showToast("Ism 24, xona ID esa 16 belgidan oshmasligi kerak.");
        return false;
    }
    return true;
}

function joinPayload() {
    return {
        name: elements.playerName.value.trim(),
        roomId: elements.roomId.value.trim(),
        password: elements.password.value,
    };
}

function setView(inRoom) {
    elements.lobby.classList.toggle("hidden", inRoom);
    elements.room.classList.toggle("hidden", !inRoom);
}

function makePlayerRow(player) {
    const row = document.createElement("div");
    row.className = "player-row";
    const details = document.createElement("div");
    details.className = "player-details";
    const avatar = document.createElement("span");
    avatar.className = "player-avatar";
    avatar.textContent = player.name.slice(0, 1).toLocaleUpperCase();
    const name = document.createElement("span");
    name.className = "player-name";
    name.textContent = player.name;
    details.append(avatar, name);

    const tags = document.createElement("span");
    tags.className = `player-tag${player.isHost ? " host" : ""}`;
    if (!player.alive) {
        tags.className = "player-tag dead";
        tags.textContent = `Chiqarildi${player.role ? ` · ${player.role}` : ""}`;
    } else if (player.isHost) {
        tags.textContent = "Xona egasi";
    } else if (player.role) {
        tags.className = "player-tag role";
        tags.textContent = player.role;
    }
    row.append(details, tags);
    return row;
}

function renderPlayers() {
    elements.playersList.replaceChildren();
    state.players.forEach((player) => elements.playersList.append(makePlayerRow(player)));
    elements.playerCount.textContent = `${state.players.length} / 12`;
}

function addVoteButton(player) {
    const row = document.createElement("div");
    row.className = `vote-row${player.alive ? "" : " eliminated"}`;
    const name = document.createElement("span");
    name.className = "player-name";
    name.textContent = player.name;
    if (player.role) name.textContent += ` · ${player.role}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary";
    button.textContent = "Ovoz berish";
    const self = state.players.find((candidate) => candidate.id === socket.id);
    button.disabled = hasVoted || !player.alive || !self || !self.alive;
    button.addEventListener("click", () => castVote(player.id));
    row.append(name, button);
    elements.votingList.append(row);
}

function renderNightControls(player) {
    const canAct = player.alive && (role === "Mafiya" || role === "Shifokor");
    elements.nightControls.classList.toggle("hidden", !canAct);
    if (!canAct) return;

    elements.nightTarget.replaceChildren();
    state.players
        .filter((candidate) => candidate.alive
            && (role !== "Mafiya" || (candidate.id !== socket.id && !mafiaAllyIds.includes(candidate.id))))
        .forEach((candidate) => {
            const option = document.createElement("option");
            option.value = candidate.id;
            option.textContent = candidate.name;
            elements.nightTarget.append(option);
        });
    elements.nightTarget.disabled = hasActed;
    elements.nightActionBtn.disabled = hasActed || elements.nightTarget.options.length === 0;
    elements.nightActionBtn.textContent = hasActed ? "Tanlov yuborildi" : "Tanlash";
    elements.nightActionStatus.textContent = hasActed
        ? "Tanlovingiz qabul qilindi. Boshqa maxsus rollar harakatini kuting."
        : role === "Mafiya"
            ? "Bir o'yinchini nishonga oling."
            : "Kechasi bir o'yinchini qutqaring. O'zingizni ham tanlashingiz mumkin.";
}

function renderGame() {
    const isPlaying = state.phase !== "lobby";
    elements.gamePanel.classList.toggle("hidden", !isPlaying);
    elements.startBtn.classList.toggle("hidden", !(state.phase === "lobby" && socket.id === state.hostId));
    elements.waitingMsg.classList.toggle("hidden", state.phase !== "lobby" || socket.id === state.hostId);
    if (!isPlaying) {
        hasVoted = false;
        hasActed = false;
        elements.roleCard.classList.add("hidden");
        return;
    }

    const self = state.players.find((player) => player.id === socket.id);
    if (!self) return;
    if (state.phase !== lastPhase && state.phase === "night") {
        hasActed = false;
        hasVoted = false;
        elements.nightActionStatus.textContent = "";
    }
    lastPhase = state.phase;
    elements.phaseEyebrow.textContent = state.phase === "night" ? "SHAHAR UXLAYDI"
        : state.phase === "day" ? "MUHOKAMA VAQTI" : "YASHIRIN OVOZ";
    elements.phaseTitle.textContent = state.phase === "night" ? "Tun"
        : state.phase === "day" ? "Kun" : "Ovoz berish";
    elements.dayBadge.textContent = `${state.dayNumber}-kun`;
    elements.phaseMessage.textContent = state.message || "";
    elements.roleCard.classList.toggle("hidden", !role);
    if (role) {
        elements.roleName.textContent = role;
        elements.roleIcon.textContent = role === "Mafiya" ? "♠" : role === "Shifokor" ? "+" : "◈";
        elements.roleHint.textContent = role === "Mafiya" ? "Shaharni egallash uchun harakat qiling."
            : role === "Shifokor" ? "Har kecha bir kishini qutqaring."
                : "Mafiyani topishga yordam bering.";
        if (role === "Mafiya" && mafiaAllyNames.length) {
            elements.roleHint.textContent = `Sheriklaringiz: ${mafiaAllyNames.join(", ")}.`;
        }
    }

    elements.dayControls.classList.toggle("hidden", state.phase !== "day");
    elements.startVotingBtn.classList.toggle("hidden", !(state.phase === "day" && socket.id === state.hostId));
    elements.startVotingBtn.disabled = false;
    elements.chatInput.disabled = !self.alive;
    const sendButton = elements.chatForm.querySelector("button");
    sendButton.disabled = !self.alive;
    elements.votingControls.classList.toggle("hidden", state.phase !== "voting");
    elements.deadNotice.classList.toggle("hidden", self.alive);
    if (state.phase === "night") renderNightControls(self);
    else elements.nightControls.classList.add("hidden");

    if (state.phase === "voting") {
        elements.voteProgress.textContent = `${state.voteCount} / ${state.requiredVotes} ovoz berildi.`;
        elements.votingList.replaceChildren();
        state.players.filter((player) => player.alive).forEach(addVoteButton);
        elements.skipVoteBtn.disabled = hasVoted || !self.alive;
    }
}

function submitRoomAction(eventName) {
    if (!validForm()) return;
    socket.emit(eventName, joinPayload());
}

document.getElementById("createRoomBtn").addEventListener("click", () => submitRoomAction("createRoom"));
document.getElementById("joinRoomBtn").addEventListener("click", () => submitRoomAction("joinRoom"));
elements.roomForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitRoomAction("joinRoom");
});
elements.startBtn.addEventListener("click", () => socket.emit("startGame"));
elements.startVotingBtn.addEventListener("click", () => socket.emit("startVoting"));
elements.nightActionBtn.addEventListener("click", () => {
    if (hasActed || !elements.nightTarget.value) return;
    socket.emit("nightAction", { targetId: elements.nightTarget.value });
});
elements.skipVoteBtn.addEventListener("click", () => castVote(null));
elements.chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = elements.chatInput.value.trim();
    if (!text) return;
    socket.emit("chatMessage", { text });
    elements.chatInput.value = "";
});
document.getElementById("leaveRoomBtn").addEventListener("click", () => {
    socket.emit("leaveRoom");
    roomCode = "";
    state = null;
    role = "";
    setView(false);
});
document.getElementById("copyRoomBtn").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText(roomCode);
        showToast("Xona ID nusxalandi.");
    } catch (error) {
        showToast("Nusxalash imkoni bo'lmadi. Xona ID ni qo'lda ulashing.");
    }
});

function castVote(targetId) {
    if (hasVoted) return;
    socket.emit("voteForPlayer", { targetId });
}

socket.on("roomJoined", (payload) => {
    roomCode = payload.state.roomCode;
    state = payload.state;
    role = "";
    mafiaAllyIds = [];
    mafiaAllyNames = [];
    lastPhase = "";
    elements.roomCode.textContent = roomCode;
    elements.gameOverBanner.classList.add("hidden");
    elements.chatMessages.replaceChildren();
    setView(true);
    renderPlayers();
    renderGame();
});

socket.on("roomState", (nextState) => {
    const previousPhase = state && state.phase;
    state = nextState;
    roomCode = nextState.roomCode;
    elements.roomCode.textContent = roomCode;
    if (nextState.phase !== "lobby") elements.gameOverBanner.classList.add("hidden");
    if (nextState.phase === "night" && previousPhase === "voting") {
        hasActed = false;
        hasVoted = false;
    }
    if (nextState.phase === "night" && previousPhase === "lobby") {
        elements.chatMessages.replaceChildren();
    }
    if (nextState.phase === "lobby" && previousPhase && previousPhase !== "lobby") {
        role = "";
        mafiaAllyIds = [];
        mafiaAllyNames = [];
        lastPhase = "";
    }
    renderPlayers();
    renderGame();
});

socket.on("yourRole", (payload) => {
    role = payload.role;
    mafiaAllyIds = payload.allies.map((ally) => ally.id);
    mafiaAllyNames = payload.allies.map((ally) => ally.name);
    renderGame();
});

socket.on("messageReceived", (message) => {
    const item = document.createElement("div");
    item.className = "chat-message";
    const sender = document.createElement("b");
    sender.textContent = `${message.sender}: `;
    const text = document.createTextNode(message.text);
    const time = document.createElement("time");
    time.textContent = new Date(message.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    item.append(sender, text, time);
    elements.chatMessages.append(item);
    elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
});

socket.on("actionConfirmed", (message) => {
    if (state && state.phase === "night") {
        hasActed = true;
        renderGame();
    } else if (state && state.phase === "voting") {
        hasVoted = true;
        renderGame();
    }
    showToast(message);
});

socket.on("gameOver", (result) => {
    const outcome = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${result.winner} g'alaba qozondi! `;
    outcome.append(title, document.createTextNode("O'yin yakunlandi. Barcha rollar: "));
    result.players.forEach((player, index) => {
        if (index) outcome.append(document.createTextNode(" · "));
        outcome.append(document.createTextNode(`${player.name} — ${player.role}`));
    });
    elements.gameOverBanner.replaceChildren(outcome);
    elements.gameOverBanner.classList.remove("hidden");
    elements.chatMessages.replaceChildren();
});

socket.on("errorMsg", showToast);
socket.on("connect_error", () => showToast("Serverga ulanib bo'lmadi. Server ishga tushganini tekshiring."));
socket.on("disconnect", () => {
    if (state) showToast("Server bilan aloqa uzildi. Sahifani yangilang va qayta kiring.");
});
