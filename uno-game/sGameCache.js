const mapCache = new Map();
const nIdLength = 8;
const nCacheTimeout = 20;

module.exports.SetPlayerCache = function(strRoomCode, strPlayerName, bIsHost, petType) {
    const strId = GetUniqueString(nIdLength);
    InsertWithCode(strId, strRoomCode, strPlayerName, bIsHost, petType, nCacheTimeout);
    return strId;
}
module.exports.GetPlayerCache = function(strId) {
    const value = mapCache.get(strId);
    return value ? value : null;
}
module.exports.SetCache = function(obj, nTimeoutSec) {
    const strId = GetUniqueString(nIdLength);
    if (!strId) return "";
    mapCache.set(strId, obj);
    if (nTimeoutSec >= 0) setTimeout(() => { module.exports.RemoveCache(strId); }, nTimeoutSec * 1000);
    return strId;
}
module.exports.GetCache = function(strId) {
    const value = mapCache.get(strId);
    return value ? value : null;
}
module.exports.RemoveCache = function(strId) {
    if (mapCache.has(strId)) mapCache.delete(strId);
}
function InsertWithCode(strId, strRoomCode, strPlayerName, bIsHost, petType, nTimeout) {
    if (!strId) return;
    mapCache.set(strId, { strRoomCode, strPlayerName, bIsHost, petType: petType || "dog" });
    if (nTimeout >= 0) setTimeout(() => { if (mapCache.has(strId)) mapCache.delete(strId); }, nTimeout * 1000);
}
InsertWithCode("rishia", "xyzw", "Rishi0", true,  "dog", -1);
InsertWithCode("rishib", "xyzw", "Rishi1", false, "cat", -1);
InsertWithCode("rishic", "xyzw", "Rishi2", false, "dog", -1);
InsertWithCode("rishid", "xyzw", "Rishi3", false, "cat", -1);
const strLetters = "abcdefghijklmnopqrstuvwxyz";
function GetRandomString(nCount) {
    let str = "";
    for (let i = 0; i < nCount; i++) str += strLetters[Math.floor(Math.random() * strLetters.length)];
    return str;
}
function GetUniqueString(nCount) {
    for (let i = 0; i < 1000; i++) {
        const strId = GetRandomString(nCount);
        if (!mapCache.has(strId)) return strId;
    }
    return "";
}
