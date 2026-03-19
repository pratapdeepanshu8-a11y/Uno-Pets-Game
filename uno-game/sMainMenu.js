let io;
let gameCache;
let gameObj;

let mapRoomCodeToPlayers = new Map();
let mapSocketIdToRoomCode = new Map();

const nMaxRoomsAllowed = 50;
const nMaxPlayersPerRoom = 4; // 4 players for pet game

const LogCritical = 1, LogError = 2, LogWarn = 3, LogInfo = 4, LogTrace = 5;
const nLogLevel = LogWarn;

function Log(level, strMessage) {
    if (level <= nLogLevel) console.log(strMessage);
}

module.exports.Init = function(_io, _gameCache, _gameObj) {
    io = _io;
    gameCache = _gameCache;
    gameObj = _gameObj;
}

module.exports.PlayerCanJoinRoomMidway = function(bJoinStatus, strCacheId) {
    const cache = gameCache.GetCache(strCacheId);
    if (!cache) {
        Log(LogError, "PlayerCanJoinRoomMidway: Cache obj does not exist");
        return;
    }
    if (!bJoinStatus) {
        io.to(cache.socketId).emit("m_JoinRoomFail", "Host did not accept");
    } else {
        const strId = gameCache.SetPlayerCache(cache.strRoomCode, cache.name, false, cache.petType);
        io.to(cache.socketId).emit("m_RedirectToGame", strId);
    }
}

module.exports.OnNewConnection = function(socket) {
    socket.on('disconnect', () => { LeaveRoom(socket); });
    socket.on("m_CreateRoom", (strPlayerName, petType) => { CreateRoom(socket, strPlayerName, petType); });
    socket.on("m_JoinRoom", (strRoomCode, strPlayerName, petType) => { JoinRoom(socket, strRoomCode, strPlayerName, petType); });
    socket.on("m_PlayerLeftRoom", () => { LeaveRoom(socket); });
    socket.on("m_KickPlayerFromRoom", (nPlayerIndex) => { KickPlayerFromRoom(socket, nPlayerIndex); });
    socket.on("m_StartGame", () => { StartGame(socket); });
}

function StartGame(socket) {
    const strRoomCode = mapSocketIdToRoomCode.get(socket.id);
    if (!strRoomCode) return;
    const mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) return;

    let index = -1;
    for (let i = 0; i < mapValue.count; i++) {
        if (mapValue.players[i].socketId === socket.id) { index = i; break; }
    }
    if (index === -1) return;

    for (let i = 0; i < mapValue.count; i++) {
        const val = mapValue.players[i];
        if (!val) continue;
        const bIsHost = (i === 0);
        const strId = gameCache.SetPlayerCache(strRoomCode, val.name, bIsHost, val.petType);
        io.to(val.socketId).emit("m_RedirectToGame", strId);
    }
}

function KickPlayerFromRoom(socketRoom, nPlayerIndex) {
    if (nPlayerIndex < 1 || nPlayerIndex > (nMaxPlayersPerRoom - 1)) return;
    let groupName = mapSocketIdToRoomCode.get(socketRoom.id);
    if (!groupName) return;
    let mapValue = mapRoomCodeToPlayers.get(groupName);
    if (!mapValue || nPlayerIndex >= mapValue.count) return;
    let playerSocket = io.sockets.connected[mapValue.players[nPlayerIndex].socketId];
    LeaveRoom(playerSocket, "You have been kicked from the room");
}

function LeaveRoom(socket, strOptionalMsgIndividual) {
    let roomCode = mapSocketIdToRoomCode.get(socket.id);
    if (!roomCode) return;
    let mapValue = mapRoomCodeToPlayers.get(roomCode);
    if (!mapValue) return;

    let index = -1;
    for (let i = 0; i < mapValue.count; i++) {
        if (mapValue.players[i].socketId === socket.id) { index = i; break; }
    }
    if (index === -1) return;

    if (index === 0) {
        socket.to(roomCode).emit("m_LeaveRoom", "Host disconnected or left the room");
        socket.emit("m_LeaveRoom", "");
        for (let i = 0; i < mapValue.count; i++) {
            let playerSocket = io.sockets.connected[mapValue.players[i].socketId];
            mapSocketIdToRoomCode.delete(mapValue.players[i].socketId);
            if (playerSocket) playerSocket.leave(roomCode);
        }
        mapRoomCodeToPlayers.delete(roomCode);
    } else {
        mapSocketIdToRoomCode.delete(socket.id);
        mapValue.count -= 1;
        mapValue.players.splice(index, 1);
        socket.leave(roomCode);
        socket.emit("m_LeaveRoom", strOptionalMsgIndividual || "");
        UpdatePlayersInRoom(roomCode);
    }
}

function UpdatePlayersInRoom(strRoomCode) {
    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) return;
    let updatePlayerData = { count: mapValue.count, playerNames: [], playerPets: [] };
    for (let i = 0; i < mapValue.count; i++) {
        updatePlayerData.playerNames[i] = mapValue.players[i].name;
        updatePlayerData.playerPets[i]  = mapValue.players[i].petType;
    }
    io.in(strRoomCode).emit("m_UpdatePlayersInRoom", updatePlayerData);
    UpdateHostButtons(strRoomCode);
}

function UpdateHostButtons(strRoomCode) {
    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) return;
    let bShowButtons = mapValue.count >= 2;
    io.to(mapValue.players[0].socketId).emit("m_UpdateHostButtons", bShowButtons);
}

function CreateRoom(socket, strPlayerName, petType) {
    if (mapRoomCodeToPlayers.size >= nMaxRoomsAllowed) {
        socket.emit("m_CreateRoomFail", "No rooms left"); return;
    }
    if (mapSocketIdToRoomCode.has(socket.id)) {
        socket.emit("m_CreateRoomFail", "Leave created room before joining a room"); return;
    }
    let strRoomCode = GenerateRoomCode();
    if (strRoomCode === "") {
        socket.emit("m_CreateRoomFail", "Could not create a unique room code"); return;
    }
    mapSocketIdToRoomCode.set(socket.id, strRoomCode);
    let value = { players: [], count: 1 };
    value.players[0] = { name: strPlayerName, socketId: socket.id, petType: petType || "dog" };
    mapRoomCodeToPlayers.set(strRoomCode, value);
    socket.join(strRoomCode);
    socket.emit("m_CreateRoomSucc", strRoomCode);
    UpdatePlayersInRoom(strRoomCode);
}

function JoinRoom(socket, strRoomCode, strPlayerName, petType) {
    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    let mapGameRunningValue = gameObj.GetGameRoom(strRoomCode);

    if (!mapValue && !mapGameRunningValue) {
        socket.emit("m_JoinRoomFail", "Room does not exist"); return;
    }
    if (mapValue && mapValue.count >= nMaxPlayersPerRoom) {
        socket.emit("m_JoinRoomFail", "Room is full (max 4 players)"); return;
    }
    if (mapGameRunningValue && mapGameRunningValue.count >= nMaxPlayersPerRoom) {
        socket.emit("m_JoinRoomFail", "Room is full (max 4 players)"); return;
    }

    if (mapValue) {
        mapValue.players[mapValue.count] = { name: strPlayerName, socketId: socket.id, petType: petType || "dog" };
        mapValue.count += 1;
        mapSocketIdToRoomCode.set(socket.id, strRoomCode);
        socket.join(strRoomCode);
        socket.emit("m_JoinRoomSucc", strRoomCode);
        UpdatePlayersInRoom(strRoomCode);
    } else if (mapGameRunningValue) {
        const nSocketCacheTimeout = 60;
        const cacheObj = { socketId: socket.id, name: strPlayerName, strRoomCode, petType: petType || "dog" };
        const strSocketCacheId = gameCache.SetCache(cacheObj, nSocketCacheTimeout);
        if (!strSocketCacheId) { socket.emit("m_JoinRoomFail", "Server Error"); return; }
        if (mapGameRunningValue.game.bRoundStarted) {
            socket.emit("m_JoinRoomFail", "Cannot join room while game is ongoing"); return;
        }
        socket.emit("m_ShowJoinRoomEnterBtn", false);
        gameObj.AskPlayerJoinRunningGame(strRoomCode, strPlayerName, strSocketCacheId);
    }
}

function GenerateRoomCode() {
    const nMaxTries = 20;
    const strLetters = "abcdefghijklmnopqrstuvwxyz";
    let bIsTaken = true, roomCode = "";
    for (let i = 0; i < nMaxTries && bIsTaken; i++) {
        roomCode = "";
        for (let j = 0; j < 4; j++) roomCode += strLetters[Math.floor(Math.random() * 26)];
        if (mapRoomCodeToPlayers.has(roomCode)) continue;
        if (gameObj.GetGameRoom(roomCode)) continue;
        if (roomCode == "xyzw") continue;
        bIsTaken = false;
    }
    return bIsTaken ? "" : roomCode;
}
