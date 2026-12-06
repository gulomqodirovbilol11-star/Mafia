const express = require("express");
const http = require("http");
const path = require("path");
const { randomInt } = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();
const PORT = Number(process.env.PORT) || 3000;
const MIN_PLAYERS = 4;
const MAX_PLAYERS = 12;

app.use(express.static(path.join(__dirname, "public")));

function roomFor(socket) {
    const roomCode = socket.data.roomCode;
    return roomCode ? rooms.get(roomCode) : undefined;
}

function publicState(room) {
    const players = room.players.map((player) => {
        const entry = {
            id: player.id,
            name: player.name,
            alive: player.alive,
            isHost: player.id === room.hostId,
        };
        if (player.rolePublic && player.role) entry.role = player.role;
        return entry;
    });

    const living = room.players.filter((player) => player.alive);
    return {
        roomCode: room.code,
        phase: room.phase,
        dayNumber: room.dayNumber,
        players,
        hostId: room.hostId,
        requiredVotes: room.phase === "voting" ? living.length : 0,
        voteCount: room.phase === "voting"
            ? living.filter((player) => room.votes.has(player.id)).length
            : 0,
        message: room.message,
    };
}

function broadcastState(room) {
    io.to(room.code).emit("roomState", publicState(room));
}

function findPlayer(room, id) {
    return room.players.find((player) => player.id === id);
}

function winnerFor(room) {
    const alive = room.players.filter((player) => player.alive);
    const mafiaCount = alive.filter((player) => player.role === "Mafiya").length;
    const civilianCount = alive.length - mafiaCount;
    if (mafiaCount === 0) return "Tinch aholi";
    if (mafiaCount >= civilianCount) return "Mafiya";
    return null;
}

function resetGame(room) {
    room.phase = "lobby";
    room.dayNumber = 0;
    room.message = "";
    room.votes.clear();
    room.nightActions.clear();
    room.players.forEach((player) => {
        player.role = null;
        player.rolePublic = false;
        player.alive = true;
    });
}

function finishGame(room, winner) {
    const results = room.players.map((player) => ({
        id: player.id,
        name: player.name,
        role: player.role,
    }));
    io.to(room.code).emit("gameOver", { winner, players: results });
    resetGame(room);
    broadcastState(room);
}

function maybeFinishGame(room) {
    const winner = winnerFor(room);
    if (!winner) return false;
    finishGame(room, winner);
    return true;
}

function resolveNight(room) {
    if (room.phase !== "night") return;
    const livingMafia = room.players.filter(
        (player) => player.alive && player.role === "Mafiya",
    );
    const doctor = room.players.find(
        (player) => player.alive && player.role === "Shifokor",
    );
    const mafiaReady = livingMafia.every((player) => room.nightActions.has(player.id));
    const doctorReady = !doctor || room.nightActions.has(doctor.id);
    if (!mafiaReady || !doctorReady) return;

    const targetCounts = new Map();
    livingMafia.forEach((player) => {
        const targetId = room.nightActions.get(player.id);
        if (targetId) targetCounts.set(targetId, (targetCounts.get(targetId) || 0) + 1);
    });

    let targetId = null;
    let highest = 0;
    let tied = false;
    targetCounts.forEach((count, id) => {
        if (count > highest) {
            targetId = id;
            highest = count;
            tied = false;
        } else if (count === highest) {
            tied = true;
        }
    });
    if (tied) {
        const tiedTargets = [...targetCounts.entries()]
            .filter(([, count]) => count === highest)
            .map(([id]) => id);
        targetId = tiedTargets[randomInt(tiedTargets.length)];
    }

    const savedId = doctor ? room.nightActions.get(doctor.id) : null;
    if (targetId && targetId !== savedId) {
        const victim = findPlayer(room, targetId);
        if (victim && victim.alive) {
            victim.alive = false;
            victim.rolePublic = true;
            room.message = `Tun: ${victim.name} o'ldirildi. Uning roli: ${victim.role}.`;
        } else {
            room.message = "Tun tinch o'tdi. Hech kim o'ldirilmadi.";
        }
    } else {
        room.message = "Tun tinch o'tdi. Hech kim o'ldirilmadi.";
    }

    room.nightActions.clear();
    if (maybeFinishGame(room)) return;
    room.phase = "day";
    broadcastState(room);
}

function resolveVote(room) {
    if (room.phase !== "voting") return;
    const living = room.players.filter((player) => player.alive);
    if (!living.every((player) => room.votes.has(player.id))) return;

    const counts = new Map();
    room.votes.forEach((targetId) => {
        if (targetId) counts.set(targetId, (counts.get(targetId) || 0) + 1);
    });
    const highest = Math.max(0, ...counts.values());
    const leaders = [...counts.entries()]
        .filter(([, count]) => count === highest && highest > 0)
        .map(([id]) => id);

    if (leaders.length === 1) {
        const eliminated = findPlayer(room, leaders[0]);
        if (eliminated && eliminated.alive) {
            eliminated.alive = false;
            eliminated.rolePublic = true;
            room.message = `${eliminated.name} ovoz berish orqali o'yindan chiqarildi. Roli: ${eliminated.role}.`;
        }
    } else {
        room.message = "Ovozlar teng bo'ldi. Bu safar hech kim chiqarilmadi.";
    }

    room.votes.clear();
    if (maybeFinishGame(room)) return;
    room.dayNumber += 1;
    room.phase = "night";
    room.nightActions.clear();
    broadcastState(room);
}

function removePlayer(socket) {
    const room = roomFor(socket);
    if (!room) return;

    const index = room.players.findIndex((player) => player.id === socket.id);
    if (index < 0) return;
    room.players.splice(index, 1);
    room.votes.delete(socket.id);
    room.nightActions.delete(socket.id);
    socket.leave(room.code);
    delete socket.data.roomCode;

    if (room.players.length === 0) {
        rooms.delete(room.code);
        return;
    }

    if (room.hostId === socket.id) room.hostId = room.players[0].id;
    if (room.phase !== "lobby" && maybeFinishGame(room)) return;
    if (room.phase === "night") {
        resolveNight(room);
    } else if (room.phase === "voting") {
        resolveVote(room);
    }
    broadcastState(room);
}

function validPlayerInput(payload) {
    if (!payload || typeof payload !== "object") return null;
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const roomCode = typeof payload.roomId === "string" ? payload.roomId.trim().toUpperCase() : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    if (!name || name.length > 24 || /[\u0000-\u001f]/.test(name)) return null;
    if (!/^[A-Z0-9_-]{3,16}$/.test(roomCode)) return null;
    if (password.length < 4 || password.length > 64) return null;
    return { name, roomCode, password };
}

io.on("connection", (socket) => {
    socket.on("createRoom", (payload) => {
        const input = validPlayerInput(payload);
        if (!input) return socket.emit("errorMsg", "Ism, xona ID yoki parol noto'g'ri.");
        if (roomFor(socket)) return socket.emit("errorMsg", "Avval joriy xonadan chiqing.");
        if (rooms.has(input.roomCode)) return socket.emit("errorMsg", "Bu xona ID band.");

        const room = {
            code: input.roomCode,
            password: input.password,
            hostId: socket.id,
            phase: "lobby",
            dayNumber: 0,
            message: "",
            players: [{
                id: socket.id,
                name: input.name,
                role: null,
                rolePublic: false,
                alive: true,
                lastChatAt: 0,
            }],
            votes: new Map(),
            nightActions: new Map(),
        };
        rooms.set(room.code, room);
        socket.data.roomCode = room.code;
        socket.join(room.code);
        socket.emit("roomJoined", { state: publicState(room), isHost: true });
        broadcastState(room);
    });

    socket.on("joinRoom", (payload) => {
        const input = validPlayerInput(payload);
        if (!input) return socket.emit("errorMsg", "Ism, xona ID yoki parol noto'g'ri.");
        if (roomFor(socket)) return socket.emit("errorMsg", "Avval joriy xonadan chiqing.");
        const room = rooms.get(input.roomCode);
        if (!room) return socket.emit("errorMsg", "Bunday xona topilmadi.");
        if (room.password !== input.password) return socket.emit("errorMsg", "Parol noto'g'ri.");
        if (room.phase !== "lobby") return socket.emit("errorMsg", "O'yin davom etmoqda.");
        if (room.players.length >= MAX_PLAYERS) return socket.emit("errorMsg", "Xona to'lgan.");
        if (room.players.some((player) => player.name.toLocaleLowerCase() === input.name.toLocaleLowerCase())) {
            return socket.emit("errorMsg", "Bu ism xonada ishlatilmoqda.");
        }

        room.players.push({
            id: socket.id,
            name: input.name,
            role: null,
            rolePublic: false,
            alive: true,
            lastChatAt: 0,
        });
        socket.data.roomCode = room.code;
        socket.join(room.code);
        socket.emit("roomJoined", { state: publicState(room), isHost: false });
        broadcastState(room);
    });

    socket.on("startGame", () => {
        const room = roomFor(socket);
        if (!room) return socket.emit("errorMsg", "Siz xona ichida emassiz.");
        if (socket.id !== room.hostId) return socket.emit("errorMsg", "Faqat xona egasi o'yinni boshlaydi.");
        if (room.phase !== "lobby") return socket.emit("errorMsg", "O'yin allaqachon boshlangan.");
        if (room.players.length < MIN_PLAYERS) {
            return socket.emit("errorMsg", `O'yinni boshlash uchun kamida ${MIN_PLAYERS} o'yinchi kerak.`);
        }

        const roles = [
            "Mafiya",
            ...(room.players.length >= 7 ? ["Mafiya"] : []),
            "Shifokor",
            ...Array(room.players.length - (room.players.length >= 7 ? 3 : 2)).fill("Tinch aholi"),
        ];
        for (let i = roles.length - 1; i > 0; i -= 1) {
            const j = randomInt(i + 1);
            [roles[i], roles[j]] = [roles[j], roles[i]];
        }

        room.players.forEach((player, index) => {
            player.role = roles[index];
            player.rolePublic = false;
            player.alive = true;
            io.to(player.id).emit("yourRole", {
                role: player.role,
                allies: player.role === "Mafiya"
                    ? room.players
                        .filter((other) => other.role === "Mafiya" && other.id !== player.id)
                        .map((other) => ({ id: other.id, name: other.name }))
                    : [],
            });
        });
        room.dayNumber = 1;
        room.phase = "night";
        room.message = "Tun boshlandi. Har kim o'z roliga mos ravishda harakat qiladi.";
        room.votes.clear();
        room.nightActions.clear();
        broadcastState(room);
    });

    socket.on("startVoting", () => {
        const room = roomFor(socket);
        if (!room) return socket.emit("errorMsg", "Xona topilmadi.");
        if (socket.id !== room.hostId) return socket.emit("errorMsg", "Faqat xona egasi ovoz berishni boshlaydi.");
        if (room.phase !== "day") return socket.emit("errorMsg", "Hozir ovoz berish mumkin emas.");
        room.phase = "voting";
        room.votes.clear();
        room.message = "Muhokama yakunlandi. Ovoz bering.";
        broadcastState(room);
    });

    socket.on("chatMessage", (payload) => {
        const room = roomFor(socket);
        const player = room && findPlayer(room, socket.id);
        if (!room || !player) return socket.emit("errorMsg", "Xona topilmadi.");
        if (room.phase !== "day" || !player.alive) {
            return socket.emit("errorMsg", "Chat faqat kunduzi tirik o'yinchilar uchun ochiq.");
        }
        const text = payload && typeof payload.text === "string" ? payload.text.trim() : "";
        if (!text || text.length > 500) return socket.emit("errorMsg", "Xabar 1 dan 500 belgigacha bo'lishi kerak.");
        const now = Date.now();
        if (now - player.lastChatAt < 500) return;
        player.lastChatAt = now;
        io.to(room.code).emit("messageReceived", {
            sender: player.name,
            text,
            time: new Date(now).toISOString(),
        });
    });

    socket.on("nightAction", (payload) => {
        const room = roomFor(socket);
        const player = room && findPlayer(room, socket.id);
        if (!room || !player) return socket.emit("errorMsg", "Xona topilmadi.");
        if (room.phase !== "night" || !player.alive) {
            return socket.emit("errorMsg", "Hozir tungi harakatni bajarib bo'lmaydi.");
        }
        if (room.nightActions.has(player.id)) return socket.emit("errorMsg", "Siz bu tun harakatni tanladingiz.");
        const target = payload && findPlayer(room, payload.targetId);
        if (!target || !target.alive) return socket.emit("errorMsg", "Tanlangan o'yinchi mavjud emas.");
        if (player.role === "Mafiya" && target.role === "Mafiya") {
            return socket.emit("errorMsg", "Mafiya o'z sherigini nishonga ololmaydi.");
        }
        if (player.role !== "Mafiya" && player.role !== "Shifokor") {
            return socket.emit("errorMsg", "Sizda tungi harakat yo'q.");
        }

        room.nightActions.set(player.id, target.id);
        socket.emit("actionConfirmed", "Tungi tanlovingiz qabul qilindi.");
        resolveNight(room);
        if (room.phase === "night") broadcastState(room);
    });

    socket.on("voteForPlayer", (payload) => {
        const room = roomFor(socket);
        const voter = room && findPlayer(room, socket.id);
        if (!room || !voter) return socket.emit("errorMsg", "Xona topilmadi.");
        if (room.phase !== "voting" || !voter.alive) {
            return socket.emit("errorMsg", "Hozir ovoz berish mumkin emas.");
        }
        if (room.votes.has(voter.id)) return socket.emit("errorMsg", "Siz allaqachon ovoz bergansiz.");
        const targetId = payload && payload.targetId;
        if (targetId !== null) {
            const target = findPlayer(room, targetId);
            if (!target || !target.alive) return socket.emit("errorMsg", "Tanlangan o'yinchi mavjud emas.");
        }
        room.votes.set(voter.id, targetId);
        socket.emit("actionConfirmed", "Ovozingiz qabul qilindi.");
        resolveVote(room);
        if (room.phase === "voting") broadcastState(room);
    });

    socket.on("leaveRoom", () => removePlayer(socket));
    socket.on("disconnect", () => removePlayer(socket));
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Mafiya server LAN manzillarida ${PORT}-portda ishga tushdi.`);
});
