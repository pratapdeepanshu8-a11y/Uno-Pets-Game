let io;
let gameCache;
let mainMenuObj;

const LogCritical = 1;
const LogError    = 2;
const LogWarn     = 3;
const LogInfo     = 4;
const LogTrace    = 5;
const nLogLevel   = LogWarn;

function Log(level, strMessage) {
    if (level <= nLogLevel) console.log(strMessage);
}

let mapRoomCodeToPlayers = new Map();
let mapSocketIdToRoomCode = new Map();
let mapRoomTimers = new Map(); // 5-minute game timers

const nMaxPlayersInRoom = 4; // Limited to 4 for pet game
const nInitialCards = 7;
const nMaxRounds = 4;
const GAME_DURATION_MS = 5 * 60 * 1000; // 5 minutes

const cardGenerator = require("./sCardGenerator.js");

module.exports.Init = function(_io, _gameCacheObj, _mainMenuObj) {
    io = _io;
    gameCache = _gameCacheObj;
    mainMenuObj = _mainMenuObj;
}

module.exports.GetGameRoom = function(strRoomCode) {
    const val = mapRoomCodeToPlayers.get(strRoomCode);
    return val ? val : null;
}

module.exports.AskPlayerJoinRunningGame = function(strRoomCode, strPlayerName, strCacheId) {
    const mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) { Log(LogWarn, "AskPlayerJoinRunningGame: room code dne in map"); return; }
    const hostSocketId = mapValue.players[mapValue.hostIndex].socketId;
    io.to(hostSocketId).emit("g_PlayerTryingToJoinActiveGame", strPlayerName, strCacheId);
}

module.exports.OnNewConnection = function(socket) {
    socket.on('disconnect', () => { LeaveRoom(socket); });
    socket.on("g_InitJoinRoom", (strCode) => { InitJoinRoom(socket, strCode); });
    socket.on("g_PlayerLeaveRoom", () => { LeaveRoom(socket); });
    socket.on("g_StartNextRound", () => { StartNextRound(socket); });
    socket.on("g_DrawCardsSelf", (nCardsCount) => { AddCardsToPlayer(socket.id, nCardsCount, true); });
    socket.on("g_PlayerEndTurn", (strCurrentCard, cardMeta) => { PlayerEndedTurn(socket, strCurrentCard, cardMeta); });
    socket.on("g_DestroyRoom", (strErrorMessage) => { DestroyRoom(socket, strErrorMessage); });
    socket.on("g_AskPlayerJoinResponse", (bJoinStatus, strCacheId) => { PlayerJoinRoomMidway(socket, bJoinStatus, strCacheId); });
    socket.on("g_RotateClosedDeckAllPlayers", () => { RotateClosedDeck(socket); });
    socket.on("g_UpdateThrownCardAllPlayers", (strCurrentCard, cardMeta) => { RotateOpenDeck(socket, strCurrentCard, cardMeta); });
    socket.on("g_RemoveCardFromMyDeck", (strCard) => { RemoveCardFromPlayerDeck(socket.id, strCard); });
}

// ---- TIMER LOGIC ----
function StartGameTimer(strRoomCode) {
    // Clear any existing timer
    if (mapRoomTimers.has(strRoomCode)) {
        clearTimeout(mapRoomTimers.get(strRoomCode));
    }

    // Send timer start to all clients
    io.in(strRoomCode).emit("g_TimerStart", GAME_DURATION_MS);

    const timerId = setTimeout(() => {
        TimeUp(strRoomCode);
    }, GAME_DURATION_MS);

    mapRoomTimers.set(strRoomCode, timerId);
}

function ClearGameTimer(strRoomCode) {
    if (mapRoomTimers.has(strRoomCode)) {
        clearTimeout(mapRoomTimers.get(strRoomCode));
        mapRoomTimers.delete(strRoomCode);
    }
}

function TimeUp(strRoomCode) {
    const mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue || !mapValue.game.bRoundStarted) return;

    // Find player with least cards
    let minCards = Infinity;
    let winnerIndex = -1;
    let winnerName = "";

    for (let i = 0; i < mapValue.count; i++) {
        const cardCount = mapValue.players[i].cards.length;
        if (cardCount < minCards) {
            minCards = cardCount;
            winnerIndex = i;
            winnerName = mapValue.players[i].name;
        }
    }

    mapValue.game.bRoundStarted = false;
    if (winnerIndex >= 0) {
        mapValue.players[winnerIndex].winCount += 1;
    }

    io.in(strRoomCode).emit("g_TimeUp", winnerName, minCards);
    io.in(strRoomCode).emit("g_SetScoreBoardVisibility", true);
    UpdateScoreBoard(strRoomCode);
}

// ---- ORIGINAL FUNCTIONS (unchanged logic) ----

function RemoveCardFromPlayerDeck(socketId, strCard) {
    const {roomCode, mapValue, index: nServerIndex} = GetGenericValuesFromSocket(socketId, "RemoveCardFromPlayerDeck");
    if (nServerIndex == -1) return;
    h_RemoveCardFromPlayer(mapValue.players[nServerIndex], strCard);
}

function RotateOpenDeck(socket, strCurrentCard, cardMeta) {
    const {roomCode: strRoomCode, mapValue, index: nServerIndex} = GetGenericValuesFromSocket(socket.id, "RotateOpenDeck");
    if (nServerIndex == -1) return;
    socket.to(strRoomCode).emit("g_UpdateThrownCard", strCurrentCard, cardMeta);
    if (cardMeta.nCardThrown !== 0) {
        const nIndex = strCurrentCard.indexOf("-");
        if (nIndex == -1) return;
        const strCardType = strCurrentCard.slice(nIndex + 1);
        if (strCardType == "reverse") {
            mapValue.game.bClockwise = !mapValue.game.bClockwise;
            io.in(strRoomCode).emit("g_SetPlayDirection", mapValue.game.bClockwise);
        }
    }
}

function RotateClosedDeck(socket) {
    const {roomCode: strRoomCode, index: nServerIndex} = GetGenericValuesFromSocket(socket.id, "RotateClosedDeck");
    if (nServerIndex == -1) return;
    socket.to(strRoomCode).emit("g_RotateClosedDeck");
}

function PlayerJoinRoomMidway(socket, bJoinStatus, strCacheId) {
    mainMenuObj.PlayerCanJoinRoomMidway(bJoinStatus, strCacheId);
}

function DestroyRoom(socket, strErrorMessage) {
    const {roomCode: strRoomCode, mapValue, index: nServerIndex} = GetGenericValuesFromSocket(socket.id, "DestroyRoom");
    if (nServerIndex == -1) return;
    socket.to(strRoomCode).emit("g_DisplayErrorMessage", strErrorMessage);
    io.in(strRoomCode).emit("g_SetScoreBoardVisibility", false);
    LeaveRoom(socket);
}

function h_CalculateNextPlayerTurn(mapValue, strCardColor, strCardType, nCardThrown) {
    const nStringIndexCur = mapValue.game.strPlayerOrder.indexOf(mapValue.game.nTurnIndex);
    if (nStringIndexCur == -1) return;
    let nStringIndexNew = nStringIndexCur + (mapValue.game.bClockwise ? 1 : -1);
    if (nCardThrown !== 0 && strCardType == "skip") {
        nStringIndexNew += (mapValue.game.bClockwise ? 1 : -1) * nCardThrown;
    }
    while (nStringIndexNew < 0) nStringIndexNew += mapValue.count;
    while (nStringIndexNew >= mapValue.count) nStringIndexNew -= mapValue.count;
    return Number(mapValue.game.strPlayerOrder[nStringIndexNew]);
}

function h_RemoveCardFromPlayer(player, strCard) {
    const cards = player.cards;
    for (let i = 0; i < cards.length; i++) {
        if (cards[i] == strCard) { cards.splice(i, 1); return true; }
    }
    return false;
}

function h_PlayerWonRound(strRoomCode, mapValue, nServerIndex) {
    const playerData = mapValue.players[nServerIndex];
    playerData.winCount += 1;
    mapValue.game.bRoundStarted = false;
    ClearGameTimer(strRoomCode);
    io.in(strRoomCode).emit("g_SetScoreBoardVisibility", true);
    UpdateScoreBoard(strRoomCode);
}

function PlayerEndedTurn(socket, strCurrentCard, cardMeta) {
    const {roomCode: strRoomCode, mapValue, index: nServerIndex} = GetGenericValuesFromSocket(socket.id, "PlayerEndedTurn");
    if (nServerIndex == -1) return;
    if (!cardMeta.hasOwnProperty("nCardThrown")) return;

    const nIndex = strCurrentCard.indexOf("-");
    if (nIndex == -1) return;
    const strCardCol  = strCurrentCard.slice(0, nIndex);
    const strCardType = strCurrentCard.slice(nIndex + 1);
    if (!strCardCol || !strCardType) return;
    if (mapValue.count != mapValue.game.strPlayerOrder.length) return;

    const playerData = mapValue.players[nServerIndex];
    const cardsData = playerData.cards.map(() => "black-back");
    socket.to(strRoomCode).emit("g_UpdateOtherPlayerCards", playerData.name, cardsData);

    if (playerData.cards.length === 0) {
        h_PlayerWonRound(strRoomCode, mapValue, nServerIndex);
    }

    const nNextPlayerIndex = h_CalculateNextPlayerTurn(mapValue, strCardCol, strCardType, cardMeta.nCardThrown);
    mapValue.game.nTurnIndex = nNextPlayerIndex;
    io.in(strRoomCode).emit("g_StartTurn", mapValue.players[nNextPlayerIndex].name, cardMeta);
}

function AddCardsToPlayer(socketId, nCardsCount, bUpdatePlayer) {
    const {roomCode: strRoomCode, mapValue, index: nServerIndex} = GetGenericValuesFromSocket(socketId, "AddCardsToPlayer");
    if (nServerIndex == -1) return;
    let newCards = cardGenerator.GetCardsDeck(nCardsCount, strRoomCode);
    const player = mapValue.players[nServerIndex];
    for (let i = 0; i < nCardsCount; i++) player.cards.push(newCards[i]);
    if (bUpdatePlayer) {
        const data = { name: player.name, winCount: player.winCount, cards: player.cards };
        io.to(socketId).emit("g_UpdateSelfCardsCount", data);
    }
}

function StartNextRound(socket) {
    const strRoomCode = mapSocketIdToRoomCode.get(socket.id);
    if (!strRoomCode) return;
    const mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue || mapValue.game.bRoundStarted) return;

    let strStartingCard;
    let bIsValid = false;
    for (let nAttempts = 0; nAttempts < 25 && !bIsValid; nAttempts++) {
        strStartingCard = cardGenerator.GetCard();
        const nIndex = strStartingCard.indexOf("-");
        if (nIndex == -1) continue;
        const strColor = strStartingCard.slice(0, nIndex);
        const strType  = strStartingCard.slice(nIndex + 1);
        if (strColor == "black") continue;
        if (strType == "draw2" || strType == "reverse" || strType == "skip") continue;
        bIsValid = true;
    }
    if (!bIsValid) return;

    mapValue.game.bRoundStarted = true;
    UpdatePlayerNum(strRoomCode, nInitialCards, true);
    io.in(strRoomCode).emit("g_StartNextRoundSuccess", strStartingCard);
    mapValue.game.nTurnIndex = Number(mapValue.game.strPlayerOrder[0]);
    const turnPlayer = mapValue.players[mapValue.game.nTurnIndex];
    io.in(strRoomCode).emit("g_StartTurn", turnPlayer.name);

    // Start 5-minute timer
    StartGameTimer(strRoomCode);
}

function LeaveRoom(socket) {
    const {roomCode: strRoomCode, mapValue: mapPlayers, index: nServerIndex} = GetGenericValuesFromSocket(socket.id, "LeaveRoom");
    if (nServerIndex == -1) return;

    mapSocketIdToRoomCode.delete(socket.id);
    mapPlayers.count -= 1;
    mapPlayers.players.splice(nServerIndex, 1);
    socket.leave(strRoomCode);

    if (mapPlayers.hostIndex == nServerIndex) mapPlayers.hostIndex = 0;

    if (mapPlayers.count == 0) {
        mapRoomCodeToPlayers.delete(strRoomCode);
        ClearGameTimer(strRoomCode);
    } else {
        mapPlayers.game.strPlayerOrder = RemovePlayerFromOrder(mapPlayers.game.strPlayerOrder, nServerIndex);
        if (mapPlayers.game.bRoundStarted) {
            // Ensure we have a valid next player after someone leaves
            if (mapPlayers.game.strPlayerOrder && mapPlayers.game.strPlayerOrder.length > 0) {
                const nNextTurn = Number(mapPlayers.game.strPlayerOrder[0]);
                const nextPlayer = mapPlayers.players[nNextTurn];
                if (nextPlayer) {
                    mapPlayers.game.nTurnIndex = nNextTurn;
                    io.in(strRoomCode).emit("g_StartTurn", nextPlayer.name, null);
                } else {
                    Log(LogWarn, `LeaveRoom: invalid next turn index ${nNextTurn} (room ${strRoomCode})`);
                }
            } else {
                Log(LogWarn, `LeaveRoom: no remaining player order for room ${strRoomCode}`);
            }
        }
        UpdatePlayerNum(strRoomCode, -1, false);
        UpdateScoreBoard(strRoomCode);
    }
}

function InitJoinRoom(socket, strCode) {
    const cacheVal = gameCache.GetPlayerCache(strCode);
    if (!cacheVal) { socket.emit("g_InitJoinRoomFailure", "Error: Invalid id"); return; }

    let strRoomCode   = cacheVal.strRoomCode;
    let strPlayerName = cacheVal.strPlayerName;
    let bIsHost       = cacheVal.bIsHost;
    let petType       = cacheVal.petType || "dog";

    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) {
        mapValue = new Object();
        mapValue.players = [];
        mapValue.count = 0;
        mapValue.game = {
            bRoundStarted: false,
            strPlayerOrder: "",
            nTurnIndex: 0,
            bClockwise: true
        };
        mapRoomCodeToPlayers.set(strRoomCode, mapValue);
    } else {
        if (mapValue.game.bRoundStarted) {
            socket.emit("g_InitJoinRoomFailure", "Cannot join room. The round has already started");
            return;
        }
    }

    socket.join(strRoomCode);
    socket.emit("g_InitJoinRoomSuccess");

    let nPlayerIndex = mapValue.count;
    if (nPlayerIndex >= nMaxPlayersInRoom) return;

    mapValue.players[nPlayerIndex] = {
        name: strPlayerName,
        socketId: socket.id,
        winCount: 0,
        petType: petType
    };
    mapValue.players[nPlayerIndex].cards = [];
    mapValue.count += 1;

    if (bIsHost) mapValue.hostIndex = nPlayerIndex;

    mapSocketIdToRoomCode.set(socket.id, strRoomCode);
    socket.join(strRoomCode);
    UpdateScoreBoard(strRoomCode);
}

function UpdateScoreBoard(strRoomCode) {
    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) return;

    let nPlayerWonName = "";
    for (let i = 0; i < mapValue.count; i++) {
        if (mapValue.players[i].winCount >= nMaxRounds) {
            nPlayerWonName = mapValue.players[i].name;
            break;
        }
    }

    const data = GenerateScoreBoardData(mapValue);
    if (data) {
        io.in(strRoomCode).emit("g_UpdateScoreBoard", data, strRoomCode);
        io.in(strRoomCode).emit("g_UpdateScoreBoard_HideBtn");
        if (data.count > 0 && mapValue.hasOwnProperty("hostIndex")) {
            const hostPlayer = mapValue.players[mapValue.hostIndex];
            if (hostPlayer) io.to(hostPlayer.socketId).emit("g_UpdateScoreBoard_ShowBtn", nPlayerWonName);
        }
    }
}

function UpdatePlayerNum(strRoomCode, nGenerateCards, bRandomizeOrder) {
    let mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) return;

    if (bRandomizeOrder === true) {
        mapValue.game.strPlayerOrder = GeneratePlayerOrder(mapValue.count);
    }

    if (nGenerateCards >= 0) {
        for (let i = 0; i < mapValue.count; i++) {
            let curPlayer = mapValue.players[i];
            if (curPlayer) curPlayer.cards = cardGenerator.GetCardsDeck(nGenerateCards, strRoomCode);
        }
    }

    for (let i = 0; i < mapValue.count; i++) {
        let curPlayer = mapValue.players[i];
        if (!curPlayer) continue;
        let generatedData = GenerateUpdatePlayerData(mapValue, i);
        io.to(curPlayer.socketId).emit("g_UpdatePlayerNum", mapValue.game.strPlayerOrder, i, generatedData);
    }
}

function GeneratePlayerOrder(nPlayerCount) {
    let orders = [];
    for (let i = 0; i < nPlayerCount; i++) orders[i] = i;
    let strOrder = "";
    for (let i = 0; i < nPlayerCount; i++) {
        let r = Math.floor(Math.random() * orders.length);
        strOrder += orders[r].toString();
        orders.splice(r, 1);
    }
    return strOrder;
}

function RemovePlayerFromOrder(strPlayerOrder, leftIndex) {
    let strOrder = "";
    for (let i = 0; i < strPlayerOrder.length; i++) {
        let r = Number(strPlayerOrder[i]);
        if (r < leftIndex)      strOrder += r.toString();
        else if (r > leftIndex) strOrder += (r - 1).toString();
    }
    return strOrder;
}

function GenerateUpdatePlayerData(mapValue, index) {
    let retValue = { players: [], count: mapValue.count };
    for (let i = 0; i < mapValue.count; i++) {
        let curPlayer = mapValue.players[i];
        retValue.players[i] = { name: curPlayer.name, winCount: curPlayer.winCount, petType: curPlayer.petType };
        retValue.players[i].cards = (i == index)
            ? curPlayer.cards.slice()
            : curPlayer.cards.map(() => "black-back");
    }
    return retValue;
}

function GenerateScoreBoardData(mapValue) {
    const returnVal = { count: mapValue.count, players: [] };
    for (let i = 0; i < mapValue.count; i++) {
        const p = mapValue.players[i];
        returnVal.players[i] = { name: p.name, winCount: p.winCount, petType: p.petType || "dog" };
    }
    return returnVal;
}

function GetGenericValuesFromSocket(socketId, strFunctionName) {
    const strRoomCode = mapSocketIdToRoomCode.get(socketId);
    if (!strRoomCode) { Log(LogWarn, "Socketid dne func:" + strFunctionName); return { roomCode: undefined, mapValue: undefined, index: -1 }; }
    const mapValue = mapRoomCodeToPlayers.get(strRoomCode);
    if (!mapValue) { Log(LogWarn, "MapValue dne func:" + strFunctionName); return { roomCode: strRoomCode, mapValue: undefined, index: -1 }; }
    let nServerIndex = -1;
    for (let i = 0; i < mapValue.count; i++) {
        if (socketId === mapValue.players[i].socketId) { nServerIndex = i; break; }
    }
    return { roomCode: strRoomCode, mapValue, index: nServerIndex };
}
