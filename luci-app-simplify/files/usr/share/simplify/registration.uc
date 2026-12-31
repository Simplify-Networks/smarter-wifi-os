'use strict';
// One local process owns enrolment and setup. LuCI supplies the authenticated
// administrator session. Inputs never select an endpoint, key or hardware ID.
import { readfile, access } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { sha256 } from 'digest';
import * as loop from 'uloop';
import zones from 'luci.zoneinfo';
import { loadStore, saveStore, initStore, randomToken, uuid, credential,
         available, hold, ensureCredential } from './enrollment.uc';
import { inventory, identity } from './inventory.uc';
import { LIVE_GATEWAY, post } from './gateway.uc';
import * as host from './mock-host.uc';

const boot=trim(readfile('/proc/sys/kernel/random/boot_id')||'');
const mock=!LIVE_GATEWAY && trim(readfile('/tmp/sysinfo/board_name')||'')==='qemu-standard-pc-i440fx-piix-1996';
const gatewayOrigin='https://register.simplify.network/os/v1/login?ticket=';
let record=null,op=null,activeSession=null,busy=false;
function nowSeconds() {
    const t=clock();
    return t[0]+t[1]/1000000000.0;
}
function remaining(s){ return max(0,int(s)+(s>int(s)?1:0)); }
function persist() {
    if (op) record.operation=op;
    else delete record.operation;
    saveStore(record);
}
const objectName = 'simplify.registration';
const countries = ' AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW ';
// Alternating inclusive starts and exclusive ends of Unicode letter / number ranges.
// Generated using Python's unicodedata.category(chr(n))[0] in ('L', 'N').
const alnum = [48,58,65,91,97,123,170,171,178,180,181,182,185,187,188,191,192,215,216,247,
248,706,710,722,736,741,748,749,750,751,880,885,886,888,890,894,895,896,902,903,
904,907,908,909,910,930,931,1014,1015,1154,1162,1328,1329,1367,1369,1370,1376,1417,1488,1515,
1519,1523,1568,1611,1632,1642,1646,1648,1649,1748,1749,1750,1765,1767,1774,1789,1791,1792,1808,1809,
1810,1840,1869,1958,1969,1970,1984,2027,2036,2038,2042,2043,2048,2070,2074,2075,2084,2085,2088,2089,
2112,2137,2144,2155,2160,2184,2185,2191,2208,2250,2308,2362,2365,2366,2384,2385,2392,2402,2406,2416,
2417,2433,2437,2445,2447,2449,2451,2473,2474,2481,2482,2483,2486,2490,2493,2494,2510,2511,2524,2526,
2527,2530,2534,2546,2548,2554,2556,2557,2565,2571,2575,2577,2579,2601,2602,2609,2610,2612,2613,2615,
2616,2618,2649,2653,2654,2655,2662,2672,2674,2677,2693,2702,2703,2706,2707,2729,2730,2737,2738,2740,
2741,2746,2749,2750,2768,2769,2784,2786,2790,2800,2809,2810,2821,2829,2831,2833,2835,2857,2858,2865,
2866,2868,2869,2874,2877,2878,2908,2910,2911,2914,2918,2928,2929,2936,2947,2948,2949,2955,2958,2961,
2962,2966,2969,2971,2972,2973,2974,2976,2979,2981,2984,2987,2990,3002,3024,3025,3046,3059,3077,3085,
3086,3089,3090,3113,3114,3130,3133,3134,3160,3163,3165,3166,3168,3170,3174,3184,3192,3199,3200,3201,
3205,3213,3214,3217,3218,3241,3242,3252,3253,3258,3261,3262,3293,3295,3296,3298,3302,3312,3313,3315,
3332,3341,3342,3345,3346,3387,3389,3390,3406,3407,3412,3415,3416,3426,3430,3449,3450,3456,3461,3479,
3482,3506,3507,3516,3517,3518,3520,3527,3558,3568,3585,3633,3634,3636,3648,3655,3664,3674,3713,3715,
3716,3717,3718,3723,3724,3748,3749,3750,3751,3761,3762,3764,3773,3774,3776,3781,3782,3783,3792,3802,
3804,3808,3840,3841,3872,3892,3904,3912,3913,3949,3976,3981,4096,4139,4159,4170,4176,4182,4186,4190,
4193,4194,4197,4199,4206,4209,4213,4226,4238,4239,4240,4250,4256,4294,4295,4296,4301,4302,4304,4347,
4348,4681,4682,4686,4688,4695,4696,4697,4698,4702,4704,4745,4746,4750,4752,4785,4786,4790,4792,4799,
4800,4801,4802,4806,4808,4823,4824,4881,4882,4886,4888,4955,4969,4989,4992,5008,5024,5110,5112,5118,
5121,5741,5743,5760,5761,5787,5792,5867,5870,5881,5888,5906,5919,5938,5952,5970,5984,5997,5998,6001,
6016,6068,6103,6104,6108,6109,6112,6122,6128,6138,6160,6170,6176,6265,6272,6277,6279,6313,6314,6315,
6320,6390,6400,6431,6470,6510,6512,6517,6528,6572,6576,6602,6608,6619,6656,6679,6688,6741,6784,6794,
6800,6810,6823,6824,6917,6964,6981,6989,6992,7002,7043,7073,7086,7142,7168,7204,7232,7242,7245,7294,
7296,7305,7312,7355,7357,7360,7401,7405,7406,7412,7413,7415,7418,7419,7424,7616,7680,7958,7960,7966,
7968,8006,8008,8014,8016,8024,8025,8026,8027,8028,8029,8030,8031,8062,8064,8117,8118,8125,8126,8127,
8130,8133,8134,8141,8144,8148,8150,8156,8160,8173,8178,8181,8182,8189,8304,8306,8308,8314,8319,8330,
8336,8349,8450,8451,8455,8456,8458,8468,8469,8470,8473,8478,8484,8485,8486,8487,8488,8489,8490,8494,
8495,8506,8508,8512,8517,8522,8526,8527,8528,8586,9312,9372,9450,9472,10102,10132,11264,11493,11499,11503,
11506,11508,11517,11518,11520,11558,11559,11560,11565,11566,11568,11624,11631,11632,11648,11671,11680,11687,11688,11695,
11696,11703,11704,11711,11712,11719,11720,11727,11728,11735,11736,11743,11823,11824,12293,12296,12321,12330,12337,12342,
12344,12349,12353,12439,12445,12448,12449,12539,12540,12544,12549,12592,12593,12687,12690,12694,12704,12736,12784,12800,
12832,12842,12872,12880,12881,12896,12928,12938,12977,12992,13312,19904,19968,42125,42192,42238,42240,42509,42512,42540,
42560,42607,42623,42654,42656,42736,42775,42784,42786,42889,42891,42955,42960,42962,42963,42964,42965,42970,42994,43010,
43011,43014,43015,43019,43020,43043,43056,43062,43072,43124,43138,43188,43216,43226,43250,43256,43259,43260,43261,43263,
43264,43302,43312,43335,43360,43389,43396,43443,43471,43482,43488,43493,43494,43519,43520,43561,43584,43587,43588,43596,
43600,43610,43616,43639,43642,43643,43646,43696,43697,43698,43701,43703,43705,43710,43712,43713,43714,43715,43739,43742,
43744,43755,43762,43765,43777,43783,43785,43791,43793,43799,43808,43815,43816,43823,43824,43867,43868,43882,43888,44003,
44016,44026,44032,55204,55216,55239,55243,55292,63744,64110,64112,64218,64256,64263,64275,64280,64285,64286,64287,64297,
64298,64311,64312,64317,64318,64319,64320,64322,64323,64325,64326,64434,64467,64830,64848,64912,64914,64968,65008,65020,
65136,65141,65142,65277,65296,65306,65313,65339,65345,65371,65382,65471,65474,65480,65482,65488,65490,65496,65498,65501,
65536,65548,65549,65575,65576,65595,65596,65598,65599,65614,65616,65630,65664,65787,65799,65844,65856,65913,65930,65932,
66176,66205,66208,66257,66273,66300,66304,66340,66349,66379,66384,66422,66432,66462,66464,66500,66504,66512,66513,66518,
66560,66718,66720,66730,66736,66772,66776,66812,66816,66856,66864,66916,66928,66939,66940,66955,66956,66963,66964,66966,
66967,66978,66979,66994,66995,67002,67003,67005,67072,67383,67392,67414,67424,67432,67456,67462,67463,67505,67506,67515,
67584,67590,67592,67593,67594,67638,67639,67641,67644,67645,67647,67670,67672,67703,67705,67743,67751,67760,67808,67827,
67828,67830,67835,67868,67872,67898,67968,68024,68028,68048,68050,68097,68112,68116,68117,68120,68121,68150,68160,68169,
68192,68223,68224,68256,68288,68296,68297,68325,68331,68336,68352,68406,68416,68438,68440,68467,68472,68498,68521,68528,
68608,68681,68736,68787,68800,68851,68858,68900,68912,68922,69216,69247,69248,69290,69296,69298,69376,69416,69424,69446,
69457,69461,69488,69506,69552,69580,69600,69623,69635,69688,69714,69744,69745,69747,69749,69750,69763,69808,69840,69865,
69872,69882,69891,69927,69942,69952,69956,69957,69959,69960,69968,70003,70006,70007,70019,70067,70081,70085,70096,70107,
70108,70109,70113,70133,70144,70162,70163,70188,70207,70209,70272,70279,70280,70281,70282,70286,70287,70302,70303,70313,
70320,70367,70384,70394,70405,70413,70415,70417,70419,70441,70442,70449,70450,70452,70453,70458,70461,70462,70480,70481,
70493,70498,70656,70709,70727,70731,70736,70746,70751,70754,70784,70832,70852,70854,70855,70856,70864,70874,71040,71087,
71128,71132,71168,71216,71236,71237,71248,71258,71296,71339,71352,71353,71360,71370,71424,71451,71472,71484,71488,71495,
71680,71724,71840,71923,71935,71943,71945,71946,71948,71956,71957,71959,71960,71984,71999,72000,72001,72002,72016,72026,
72096,72104,72106,72145,72161,72162,72163,72164,72192,72193,72203,72243,72250,72251,72272,72273,72284,72330,72349,72350,
72368,72441,72704,72713,72714,72751,72768,72769,72784,72813,72818,72848,72960,72967,72968,72970,72971,73009,73030,73031,
73040,73050,73056,73062,73063,73065,73066,73098,73112,73113,73120,73130,73440,73459,73474,73475,73476,73489,73490,73524,
73552,73562,73648,73649,73664,73685,73728,74650,74752,74863,74880,75076,77712,77809,77824,78896,78913,78919,82944,83527,
92160,92729,92736,92767,92768,92778,92784,92863,92864,92874,92880,92910,92928,92976,92992,92996,93008,93018,93019,93026,
93027,93048,93053,93072,93760,93847,93952,94027,94032,94033,94099,94112,94176,94178,94179,94180,94208,100344,100352,101590,
101632,101641,110576,110580,110581,110588,110589,110591,110592,110883,110898,110899,110928,110931,110933,110934,110948,110952,110960,111356,
113664,113771,113776,113789,113792,113801,113808,113818,119488,119508,119520,119540,119648,119673,119808,119893,119894,119965,119966,119968,
119970,119971,119973,119975,119977,119981,119982,119994,119995,119996,119997,120004,120005,120070,120071,120075,120077,120085,120086,120093,
120094,120122,120123,120127,120128,120133,120134,120135,120138,120145,120146,120486,120488,120513,120514,120539,120540,120571,120572,120597,
120598,120629,120630,120655,120656,120687,120688,120713,120714,120745,120746,120771,120772,120780,120782,120832,122624,122655,122661,122667,
122928,122990,123136,123181,123191,123198,123200,123210,123214,123215,123536,123566,123584,123628,123632,123642,124112,124140,124144,124154,
124896,124903,124904,124908,124909,124911,124912,124927,124928,125125,125127,125136,125184,125252,125259,125260,125264,125274,126065,126124,
126125,126128,126129,126133,126209,126254,126255,126270,126464,126468,126469,126496,126497,126499,126500,126501,126503,126504,126505,126515,
126516,126520,126521,126522,126523,126524,126530,126531,126535,126536,126537,126538,126539,126540,126541,126544,126545,126547,126548,126549,
126551,126552,126553,126554,126555,126556,126557,126558,126559,126560,126561,126563,126564,126565,126567,126571,126572,126579,126580,126584,
126585,126589,126590,126591,126592,126602,126603,126620,126625,126628,126629,126634,126635,126652,127232,127245,130032,130042,131072,173792,
173824,177978,177984,178206,178208,183970,183984,191457,194560,195102,196608,201547,201552,205744];

// ucode lc() is ASCII-only. Unicode lowercase ranges are start, end,
// stride, delta from Python str.lower(). A multi-codepoint expansion
// contains a combining mark excluded by the prefix alphabet.
const lowerRanges=[
[65,90,1,32],[192,214,1,32],[216,222,1,32],[256,302,2,1],[306,310,2,1],[313,327,2,1],
[330,374,2,1],[376,376,0,-121],[377,381,2,1],[385,385,0,210],[386,388,2,1],[390,390,0,206],
[391,391,0,1],[393,394,1,205],[395,395,0,1],[398,398,0,79],[399,399,0,202],[400,400,0,203],
[401,401,0,1],[403,403,0,205],[404,404,0,207],[406,406,0,211],[407,407,0,209],[408,408,0,1],
[412,412,0,211],[413,413,0,213],[415,415,0,214],[416,420,2,1],[422,422,0,218],[423,423,0,1],
[425,425,0,218],[428,428,0,1],[430,430,0,218],[431,431,0,1],[433,434,1,217],[435,437,2,1],
[439,439,0,219],[440,440,0,1],[444,444,0,1],[452,452,0,2],[453,453,0,1],[455,455,0,2],
[456,456,0,1],[458,458,0,2],[459,475,2,1],[478,494,2,1],[497,497,0,2],[498,500,2,1],
[502,502,0,-97],[503,503,0,-56],[504,542,2,1],[544,544,0,-130],[546,562,2,1],[570,570,0,10795],
[571,571,0,1],[573,573,0,-163],[574,574,0,10792],[577,577,0,1],[579,579,0,-195],[580,580,0,69],
[581,581,0,71],[582,590,2,1],[880,882,2,1],[886,886,0,1],[895,895,0,116],[902,902,0,38],
[904,906,1,37],[908,908,0,64],[910,911,1,63],[913,929,1,32],[931,939,1,32],[975,975,0,8],
[984,1006,2,1],[1012,1012,0,-60],[1015,1015,0,1],[1017,1017,0,-7],[1018,1018,0,1],[1021,1023,1,-130],
[1024,1039,1,80],[1040,1071,1,32],[1120,1152,2,1],[1162,1214,2,1],[1216,1216,0,15],[1217,1229,2,1],
[1232,1326,2,1],[1329,1366,1,48],[4256,4293,1,7264],[4295,4295,0,7264],[4301,4301,0,7264],[5024,5103,1,38864],
[5104,5109,1,8],[7312,7354,1,-3008],[7357,7359,1,-3008],[7680,7828,2,1],[7838,7838,0,-7615],[7840,7934,2,1],
[7944,7951,1,-8],[7960,7965,1,-8],[7976,7983,1,-8],[7992,7999,1,-8],[8008,8013,1,-8],[8025,8031,2,-8],
[8040,8047,1,-8],[8072,8079,1,-8],[8088,8095,1,-8],[8104,8111,1,-8],[8120,8121,1,-8],[8122,8123,1,-74],
[8124,8124,0,-9],[8136,8139,1,-86],[8140,8140,0,-9],[8152,8153,1,-8],[8154,8155,1,-100],[8168,8169,1,-8],
[8170,8171,1,-112],[8172,8172,0,-7],[8184,8185,1,-128],[8186,8187,1,-126],[8188,8188,0,-9],[8486,8486,0,-7517],
[8490,8490,0,-8383],[8491,8491,0,-8262],[8498,8498,0,28],[8544,8559,1,16],[8579,8579,0,1],[9398,9423,1,26],
[11264,11311,1,48],[11360,11360,0,1],[11362,11362,0,-10743],[11363,11363,0,-3814],[11364,11364,0,-10727],[11367,11371,2,1],
[11373,11373,0,-10780],[11374,11374,0,-10749],[11375,11375,0,-10783],[11376,11376,0,-10782],[11378,11378,0,1],[11381,11381,0,1],
[11390,11391,1,-10815],[11392,11490,2,1],[11499,11501,2,1],[11506,11506,0,1],[42560,42604,2,1],[42624,42650,2,1],
[42786,42798,2,1],[42802,42862,2,1],[42873,42875,2,1],[42877,42877,0,-35332],[42878,42886,2,1],[42891,42891,0,1],
[42893,42893,0,-42280],[42896,42898,2,1],[42902,42920,2,1],[42922,42922,0,-42308],[42923,42923,0,-42319],[42924,42924,0,-42315],
[42925,42925,0,-42305],[42926,42926,0,-42308],[42928,42928,0,-42258],[42929,42929,0,-42282],[42930,42930,0,-42261],[42931,42931,0,928],
[42932,42946,2,1],[42948,42948,0,-48],[42949,42949,0,-42307],[42950,42950,0,-35384],[42951,42953,2,1],[42960,42960,0,1],
[42966,42968,2,1],[42997,42997,0,1],[65313,65338,1,32],[66560,66599,1,40],[66736,66771,1,40],[66928,66938,1,39],
[66940,66954,1,39],[66956,66962,1,39],[66964,66965,1,39],[68736,68786,1,64],[71840,71871,1,32],[93760,93791,1,32],
[125184,125217,1,34]];
function folded(cp) {
    for (let r in lowerRanges) {
        if (r[0]>cp) break;
        if (cp<=r[1] && (!r[2] || (cp-r[0])%r[2]==0)) return cp+r[3];
    }
    return cp;
}
function nameKey(s) {
    let key='';
    if (type(s) != 'string' || length(s) < 1 || length(s) > 15) return false;
    for (let i = 0; i < length(s);) {
        let start = i, cp = ord(s, i++);
        if (cp == 45 || cp == 46) { key+=chr(cp); continue; }
        let extra = cp < 128 ? 0 : cp < 194 ? -1 : cp < 224 ? 1 : cp < 240 ? 2 : cp < 245 ? 3 : -1;
        if (extra < 0 || i + extra > length(s)) return false;
        if (extra) cp &= 63 >> extra;
        for (let n = 0; n < extra; n++) {
            let next = ord(s, i++);
            if ((next & 192) != 128) return false;
            cp = (cp << 6) | (next & 63);
        }
        if (uchr(cp) !== substr(s, start, i-start)) return false;
        let lo = 0, hi = length(alnum);
        while (lo < hi) {
            let mid = (lo + hi) >> 1;
            if (alnum[mid] <= cp) lo = mid + 1;
            else hi = mid;
        }
        if (!(lo & 1)) return false;
        key+=uchr(folded(cp));
    }
    return key;
}

function errorReply(error) { return { ok: false, error }; }
// ucode's regex anchors can also match each line. Reject partial matches.
function fullMatch(value,pattern) {
    const m=match(value,pattern);
    return m && m[0]===value;
}
function exact(p,fields) {
    if (type(p)!='object' || length(keys(p))!=length(fields)) return false;
    for (let field in fields) if (!exists(p,field)) return false;
    return true;
}
function coordinate(v, limit) {
    return (type(v) == 'int' || type(v) == 'double') && v >= -limit && v <= limit;
}
function allowed(bus,sid,scope,object,method) {
    return bus.call('session','access',{
        ubus_rpc_session:sid, scope, object, 'function':method
    })?.access === true;
}
function authorized(bus,sid) {
    if (type(sid) != 'string' || !fullMatch(sid,/^[0-9a-f]{32}$/) || match(sid,/^0+$/)) return false;
    return allowed(bus,sid,'ubus',objectName,'call') &&
        allowed(bus,sid,'uci','wireless','read') && allowed(bus,sid,'uci','wireless','write') &&
        allowed(bus,sid,'ubus','uci','set') && allowed(bus,sid,'ubus','uci','apply') &&
        allowed(bus,sid,'ubus','uci','confirm');
}
function mac(s) {
    if (type(s)!='string' || !fullMatch(s,/^[A-Fa-f0-9]{2}(:[A-Fa-f0-9]{2}){5}$/) ||
        s=='00:00:00:00:00:00' || (int(substr(s,0,2),16)&1)) return null;
    return uc(s);
}
function radioFor(rows,band,bssid) {
    for (let row in rows) if (row.band===band && (bssid==null || row.bssid===bssid)) return row;
    return null;
}
function pair(row) { return {band:row.band,bssid:row.bssid}; }
function mapped(rows,expected) {
    if (length(rows)!==length(expected)) return false;
    for (let target in expected) {
        const row=radioFor(rows,target.band,target.bssid);
        if (!row || row.profile!==target.profile || row.device!==target.device ||
            row.radio!==target.radio || row.security!==target.security) return false;
    }
    return true;
}
function timezone() {
    const zone=cursor().get('system','@system[0]','zonename');
    return type(zone)=='string' && exists(zones,zone) ? zone : 'UTC';
}
function signIn(p) {
    if (op.page && p.page===op.page && exact(p,['page','declined']) && p.declined===true) {
        op.declined=true;
        op.page=null;
        return {ok:true};
    }
    if (!exact(p,['page','provider','newUser','registered'])) return errorReply('invalid_request');
    if (!op.page || op.signedIn || p.page!==op.page ||
        index(['Google','Facebook','Apple','WeChat'],p.provider)<0 ||
        type(p.newUser)!='bool' || type(p.registered)!='bool') return errorReply('sign_in_required');
    if (p.provider!==(op.provider??'Google'))return errorReply('access_denied');
    if (p.newUser && !p.registered) return errorReply('registration_required');
    op.signedIn=true;
    return {ok:true};
}
function wizardCreate(p) {
    if (!op.signedIn || !op.page || p.page!==op.page || op.selection) return errorReply('sign_in_required');
    if (!exact(p,['page','mode','networks','country','timezone','latitude','longitude','access','pricing']))
        return errorReply('invalid_request');
    if (index(['single','separate'],p.mode)<0 || type(p.networks)!='array' ||
        !length(p.networks) || length(p.networks)>length(op.rows) ||
        (p.mode=='single' ? length(p.networks)!=1 : length(p.networks)<2) ||
        index(['Public','Private'],p.access)<0 || index(['Free','Paid'],p.pricing)<0)
        return errorReply('invalid_options');
    if (!coordinate(p.latitude,90) || !coordinate(p.longitude,180)) return errorReply('invalid_location');
    if (type(p.country)!='string' || length(p.country)!=2 ||
        index(countries,' '+p.country+' ')<0) return errorReply('invalid_country');
    if (type(p.timezone)!='string' || (p.timezone!='UTC' && !exists(zones,p.timezone)))
        return errorReply('invalid_timezone');
    if (p.pricing=='Paid' && p.country=='AQ') return errorReply('pricing_unavailable');
    let seen={}, prefixes=[], networks=[];
    for (let n in p.networks) {
        if (!exact(n,['bands','wifiName']) || type(n.bands)!='array' || !length(n.bands) ||
            (p.mode=='separate' && length(n.bands)!=1)) return errorReply('invalid_options');
        const key=nameKey(n.wifiName);
        if (!key || index(prefixes,key)>=0) return errorReply('invalid_name');
        push(prefixes,key);
        let radios=[], fifth=null;
        for (let band in n.bands) {
            const row=radioFor(op.rows,band);
            if (!row || seen[band]) return errorReply('invalid_options');
            const octet=substr(row.bssid,12,2);
            if (fifth!=null && octet!==fifth) return errorReply('incompatible_radios');
            fifth=octet;
            seen[band]=true;
            push(radios,pair(row));
        }
        push(networks,{wifiName:n.wifiName,radios});
    }
    op.selection={mode:p.mode,networks,access:p.access,pricing:p.pricing};
    op.page=null;
    return {ok:true};
}

function validNetwork(d,r,name) {
    const paid=d.pricing=='Paid', n=length(name);
    if (r.hotspotId==='00000000-0000-0000-0000-000000000000' ||
        type(r.hotspotId)!='string' || !fullMatch(r.hotspotId,/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) ||
        type(r.ssid)!='string' || length(r.ssid)!=n+17 || length(r.ssid)>32 ||
        substr(r.ssid,0,n)!==name ||
        !fullMatch(substr(r.ssid,n),paid?/^-[A-Z2-9]{7}@simplify$/:/^-[A-Z2-9]{7}@Simplify$/) ||
        type(r.password)!='string' || !fullMatch(r.password,/^[ -~]{8,63}$/)) return false;
    return true;
}
function opaque(v) { return type(v)=='string' && fullMatch(v,/^[A-Za-z0-9_-]{43}$/); }
function identifier(v) { return type(v)=='string' && fullMatch(v,/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/); }
function device(bus,rows) {
    if (!mock) return identity(bus,rows);
    // QEMU lacks a manufacturer serial. This identity is used only by the
    // isolated emulator, with a real observed parent interface and APs.
    const parent=mac(trim(readfile('/sys/class/net/eth0/address')||''));
    if (!parent) return null;
    return {macAddress:parent,serialNumber:'QEMU-LAB-01',model:'OpenWrt virtual router',
            osVersion:'1.0.3',radios:map(rows,pair)};
}
// Only the build-disabled QEMU fixture can reach these wizard methods.
// The deployed transport never takes user choices from ubus.
function simulate(endpoint,headers,body) {
    if (!mock) return {status:0};
    if (!identifier(headers['Idempotency-Key']) || headers['Content-Type']!='application/json')
        return {status:400};
    if (endpoint==='enroll') {
        if (!exact(headers,['Content-Type','Idempotency-Key','X-API-Key']) || !opaque(headers['X-API-Key']) ||
            !exact(body,['macAddress','serialNumber','model','osVersion','radios','nonce']) ||
            !opaque(body.nonce) || !length(body.radios)) return {status:401,body:{error:'invalid_enrollment_key'}};
        // A repeat of the exact durable mock claim recovers the same fictional device.
        const digest=sha256(sprintf('%J',[headers['Idempotency-Key'],body]));
        return {status:201,body:{success:true,deviceCredential:'sw1_'+substr(digest,0,43)}};
    }
    if (!op || !exact(headers,['Content-Type','Authorization','Idempotency-Key']) ||
        headers['Idempotency-Key']!==op.requestId || headers.Authorization!=='Bearer '+record.credential)
        return {status:401,body:{error:'invalid_device'}};
    if (endpoint==='auth' && exact(body,['flow','osVersion','timezone','radios']) && body.flow==='radio-v1')
        return {status:201,body:{setupId:randomToken(),loginUrl:gatewayOrigin+randomToken(),expiresIn:600,interval:5}};
    if (endpoint!='hotspots' || !exact(body,['setupId']) || body.setupId!==op.setupId) return {status:400};
    if (op.declined) return {status:403,body:{error:'access_denied'}};
    if (!op.selection)
        return {status:202,retryAfter:5,body:{status:'authorization_pending',interval:5,expiresIn:remaining(op.expires-nowSeconds())}};
    if (op.issued) return {status:200,body:op.issued};
    const d=op.selection, paid=d.pricing=='Paid';
    let networks=[];
    for (let n in d.networks) {
        const suffix='-ABCDEF'+chr(71+length(networks))+(paid?'@simplify':'@Simplify');
        push(networks,{hotspotId:uuid(),ssid:n.wifiName+suffix,password:'Lab-'+substr(randomToken(),0,16),
                       radios:map(n.radios,pair)});
    }
    op.issued={success:true,mode:d.mode,access:d.access,pricing:d.pricing,price:paid?2.50:0,currency:'MYR',networks};
    persist();
    return {status:201,body:op.issued};
}
function send(endpoint,headers,payload){
    if (mock) return simulate(endpoint,headers,payload);
    if (!LIVE_GATEWAY) return {status:0};
    return post(endpoint,headers,payload);
}
function setupPost(endpoint,payload) {
    if (!credential(record.credential) || op.deviceMark!==sha256(record.credential))
        return {status:401,body:{error:'invalid_device'}};
    return send(endpoint,{'Content-Type':'application/json',Authorization:'Bearer '+record.credential,
                          'Idempotency-Key':op.requestId},payload);
}
function checkedDraft(body) {
    const d=mock?op.selection:null;
    if (!exact(body,['success','mode','access','pricing','currency','price','networks']) ||
        body.success!==true || index(['single','separate'],body.mode)<0 ||
        index(['Public','Private'],body.access)<0 || index(['Free','Paid'],body.pricing)<0 ||
        type(body.networks)!='array' || (body.mode=='single'?length(body.networks)!=1:
        length(body.networks)<2 || length(body.networks)>3) ||
        type(body.currency)!='string' || !fullMatch(body.currency,/^[A-Z]{3}$/) ||
        (type(body.price)!='int' && type(body.price)!='double') || (body.price-body.price)!=0 ||
        (body.pricing=='Paid'?body.price<=0:body.price!=0)) return null;
    if (mock && (!d || body.mode!==d.mode || body.pricing!==d.pricing || body.access!==d.access ||
        length(body.networks)!=length(d.networks))) return null;
    let networks=[],ids={},names=[],seen={},passwords=[];
    for (let r in body.networks) {
        if (!exact(r,['hotspotId','ssid','password','radios']) || type(r.ssid)!='string' ||
            type(r.radios)!='array' || !length(r.radios) || length(r.radios)>length(op.rows) ||
            (body.mode=='separate' && length(r.radios)!=1)) return null;
        let radios=[], fifth=null;
        const name=substr(r.ssid,0,length(r.ssid)-17), key=nameKey(name);
        if (!key || !validNetwork(body,r,name) || ids[r.hotspotId] || index(names,key)>=0 ||
            index(passwords,r.password)>=0 || r.hotspotId===op.requestId ||
            index(r.password,record.credential)>=0 || index(r.password,op.setupId)>=0) return null;
        const expected=d?filter(d.networks,x=>x.wifiName===name)[0]:null;
        if (d && (!expected || length(expected.radios)!=length(r.radios))) return null;
        for (let target in r.radios) {
            if (!exact(target,['band','bssid']) || !mac(target.bssid) || target.bssid!==mac(target.bssid)) return null;
            const row=radioFor(op.rows,target.band,target.bssid);
            if (!row || seen[row.band] || (expected && !radioFor(expected.radios,row.band,row.bssid))) return null;
            seen[row.band]=true;
            const octet=substr(row.bssid,12,2);
            if (fifth!=null && octet!==fifth) return null;
            fifth=octet;
            push(radios,{...pair(row),profile:row.profile});
        }
        ids[r.hotspotId]=true; push(names,key); push(passwords,r.password);
        push(networks,{...r,radios});
    }
    return {mode:body.mode,access:body.access,pricing:body.pricing,currency:body.currency,price:body.price,networks};
}
// A local HTTP browser supplies a draft ID only. The daemon owns the secret
// values, the session's complete delta check and one checked rpcd transaction.
function collectOriginal(d) {
    const c=cursor(), group={};
    for (let n in d.networks) for (let r in n.radios) {
        const ap=c.get_all('wireless',r.profile);
        if (type(ap?.ssid)!='string'||type(ap.key)!='string')die('mapping_changed');
        group[r.profile]={ssid:ap.ssid,key:ap.key};
    }
    return group;
}
function desired() {
    let group={};
    for (let n in op.draft.networks) for (let r in n.radios)
        group[r.profile]={ssid:n.ssid,key:n.password};
    return group;
}
function matches(group){
    const c=cursor();
    for (let profile,x in group){
        const ap=c.get_all('wireless',profile);
        if (ap?.['.type']!=='wifi-iface'||ap.ssid!==x.ssid||ap.key!==x.key)return false;
    }
    return length(keys(group))>0;
}
function checkedConfig(sid,bus,action,params){
    bus.error();
    const r=bus.call('uci',action,{...params,ubus_rpc_session:sid});
    return !bus.error(true) && (r??true);
}
function delta(sid,bus,group,partial){
    const changes=checkedConfig(sid,bus,'changes',{})?.changes;
    if(type(changes)!='object')return -1;
    let seen={},count=0;
    for (let pkg,rows in changes){
        if(type(rows)!='array')return -1;
        for(let row in rows){
            if(pkg!='wireless'||type(row)!='array'||length(row)!=4||row[0]!=='set'||
               !exists(group,row[1])||index(['ssid','key'],row[2])<0||
               group[row[1]][row[2]]!==row[3])return -1;
            const tag=row[1]+'.'+row[2];
            if(seen[tag])return -1;
            seen[tag]=true; count++;
        }
    }
    if(!partial)for(let profile,want in group)for(let key,value in want)
        if(value!==op.original[profile][key]&&!seen[profile+'.'+key])return -1;
    return count;
}
function cleanup(bus,sid,group){
    if(delta(sid,bus,group,true)>0)checkedConfig(sid,bus,'revert',{config:'wireless'});
}
function snapshot(){
    return access('/var/run/rpcd/snapshot-files/wireless')||access('/var/run/rpcd/snapshot-delta/wireless')||
           access('/var/run/rpcd/snapshot/wireless')||access('/var/run/rpcd/snapshot-uci/wireless');
}
function applying(now){
    return {ok:true,state:'applying',draftId:op.draftId,timeout:90,expiresIn:min(90,remaining(op.deadline-now))};
}
function pending(){
    op.state='pending';delete op.deadline;delete op.applyBoot;persist();
    return {ok:true,state:'pending'};
}
function completed(){
    const kept={state:'completed',owner:op.owner,boot,session:op.session,draftId:op.draftId};
    if(mock){
        kept.provider=op.provider??'Google';
        kept.summary=host.completedSummary(op.draft,time());
    }
    op=kept;
    persist();return {ok:true,state:'completed'};
}
function stage(bus,sid) {
    if (!allowed(bus,sid,'ubus','uci','rollback')||!allowed(bus,sid,'ubus','uci','revert'))
        return errorReply('unauthorized');
    if (!mapped(inventory(bus),op.rows)||!matches(op.original))return errorReply('mapping_changed');
    const group=desired();
    if (snapshot()||delta(sid,bus,{},false)!==0)return errorReply('busy');
    let staged={};
    for (let profile,want in group) {
        staged[profile]=want;
        if (!checkedConfig(sid,bus,'set',{config:'wireless',section:profile,values:want})||
            delta(sid,bus,staged,false)<0){
            cleanup(bus,sid,staged);return errorReply('verification_failed');
        }
    }
    if (!authorized(bus,sid)||!mapped(inventory(bus),op.rows)||!matches(op.original)||
        snapshot()||delta(sid,bus,group,false)<=0){
        cleanup(bus,sid,group);return errorReply('mapping_changed');
    }
    op.state='applying';op.deadline=nowSeconds()+90;op.applyBoot=boot;
    try {persist();}catch(e){cleanup(bus,sid,group);die('storage_error');}
    if (delta(sid,bus,group,false)<=0||!checkedConfig(sid,bus,'apply',{rollback:true,timeout:90})){
        if(!snapshot()&&matches(op.original)){cleanup(bus,sid,group);pending();}
        return errorReply('verification_failed');
    }
    return applying(nowSeconds());
}
function finish(bus,sid,keep) {
    const group=desired();
    if (keep&&nowSeconds()<op.deadline&&snapshot()&&matches(group)&&mapped(inventory(bus),op.rows)&&
        delta(sid,bus,{},false)===0&&authorized(bus,sid)){
        if (!checkedConfig(sid,bus,'confirm',{}))return errorReply('busy');
        return completed();
    }
    if(snapshot()&&!checkedConfig(sid,bus,'rollback',{}))return errorReply('busy');
    if (!matches(op.original))return errorReply('recovery_required');
    cleanup(bus,sid,group);
    const reply=pending();
    return keep?errorReply('rolled_back'):reply;
}
// rpcd snapshots live in RAM. After a reboot, restore only a strictly
// matching tentative group. A foreign configuration always requires review.
function recoverBoot(bus) {
    if(op?.state!='applying'||op.applyBoot===boot)return;
    if(matches(op.original)){pending();return;}
    if(snapshot()||!matches(desired()))return;
    const c=cursor();
    for (let n in op.draft.networks)for(let target in n.radios) {
        const row=radioFor(op.rows,target.band,target.bssid), ap=c.get_all('wireless',target.profile);
        if(!row||row.profile!==target.profile||ap?.device!==row.radio||ap.mode!='ap'||
           ap.encryption!==row.security)return;
    }
    for(let profile,values in op.original)for(let field,value in values)
        if(!c.set('wireless',profile,field,value))return;
    if(!c.commit('wireless')||!matches(op.original))return;
    bus.call('uci','reload_config',{});
    pending();
}
// A private operation holds one UUID, immutable auth body and session binding.
// Fresh admin authentication as the same account is required after a reboot.
function principal(bus,sid) {
    if (!authorized(bus,sid)) return null;
    const name=bus.call('session','get',{ubus_rpc_session:sid,keys:['username']})?.values?.username;
    return type(name)=='string' && length(name)>0 && length(name)<=128?name:null;
}
function bindSession(bus,sid,owner) {
    if (!op) return true;
    if (op.owner!==owner) return false;
    if (op.session!==sha256(sid)) {
        if (activeSession && authorized(bus,activeSession)) return false;
        if (op.boot===boot && !activeSession) {
            // A service restart alone does not end an existing session.
            if (op.state!='completed' && op.state!='pending') return false;
        }
        op.session=sha256(sid); op.boot=boot; persist();
    }
    activeSession=sid;
    return true;
}
function failure(reason) {
    const failed={state:'conflict',reason,session:op.session,boot,owner:op.owner};
    if(mock)failed.provider=op.provider??'Google';
    op=failed;
    persist();
    return errorReply(reason);
}
function stopped(reason) {
    op=null;
    persist();
    return errorReply(reason);
}
function rejected(result) {
    const status=result?.status, reason=result?.body?.error;
    if (status===401 && reason==='invalid_device') {
        delete record.operation;
        op=null;
        return hold(record,'invalid_device');
    }
    if ((status===401 && reason==='sign_in_required') ||
        (status===403 && index(['radio_not_authorised','access_denied'],reason)>=0) ||
        (status===422 && index(['incompatible_radios','pricing_unavailable'],reason)>=0))
        return stopped(reason);
    return failure(status===403 || status===409?'conflict':'invalid_gateway_response');
}
function transient(r){
    return !r || index([0,429,502,503,504],r.status)>=0;
}
function delay(r) {
    const n=r?.retryAfter;
    return type(n)=='int' && n>0?n:0;
}
function waiting(now) {
    return {ok:true,state:'awaiting',ticket:op.ticket,interval:op.interval,expiresIn:remaining(op.expires-now),
            retryAfter:remaining(op.next-now)};
}
function started(now){
    const timing=waiting(now);
    if (mock) return {...timing,mockTicket:op.ticket};
    return {...timing,loginUrl:op.login};
}
function start(bus,sid,owner,now,user) {
    if (op && op.state=='awaiting')return errorReply('retry_required');
    if (op && op.state!='starting')return errorReply('already_registered');
    const rows=inventory(bus);
    if (!length(rows))return errorReply('invalid_hardware');
    const hardware=record.credential?null:device(bus,rows);
    const result=ensureCredential(record,hardware,send,time());
    if (!result.ok)return result;
    if (!authorized(bus,sid))return errorReply('unauthorized');
    if (!mapped(inventory(bus),rows))return errorReply('mapping_changed');
    now=nowSeconds();
    if (!op) {
        activeSession=sid;
        const request={flow:'radio-v1',osVersion:'1.0.3',timezone:timezone(),radios:map(rows,pair)};
        op={state:'starting',owner,session:sha256(sid),boot,rows,request,requestId:uuid(),
            deviceMark:sha256(result.credential),expires:now+600,next:now,retries:0};
        if(mock)op.provider=user.provider;
        persist();
    }
    if (!mapped(rows,op.rows))return errorReply('mapping_changed');
    if (now<op.next)return {ok:false,error:'auth_pending',retryAfter:remaining(op.next-now)};
    const r=setupPost('auth',op.request);
    now=nowSeconds();
    if (now>=op.expires)return stopped('sign_in_required');
    if (transient(r)) {
        if (op.retries>=3)return stopped('gateway_unavailable');
        const wait=max(5<<op.retries,delay(r));
        if (now+wait>=op.expires)return stopped('gateway_unavailable');
        op.next=now+wait;op.retries++;persist();
        return {ok:false,error:'auth_pending',retryAfter:wait};
    }
    if (r.status!==201)return rejected(r);
    const a=r.body;
    if (!opaque(a?.setupId) || a.expiresIn!==600 || a.interval!==5 ||
        type(a.loginUrl)!='string' || index(a.loginUrl,gatewayOrigin)!==0 ||
        !opaque(substr(a.loginUrl,length(gatewayOrigin))) || a.setupId===record.credential ||
        index(a.loginUrl,a.setupId)>=0 || index(a.loginUrl,record.credential)>=0)
        return failure('invalid_gateway_response');
    op.state='awaiting';op.setupId=a.setupId;op.login=a.loginUrl;
    op.ticket=randomToken();op.interval=5;op.next=now+max(5,delay(r));op.retries=0;
    persist();
    return started(now);
}
function draft(bus,secure) {
    if (!mapped(inventory(bus),op.rows))return errorReply('mapping_changed');
    const c=cursor(), d=op.draft;
    let networks=[];
    for (let n in d.networks){
        const radios=map(n.radios,t=>({...t,previousSsid:c.get('wireless',t.profile,'ssid')}));
        let item={hotspotId:n.hotspotId,ssid:n.ssid,radios};
        if (secure) item.password=n.password;
        else item.passwordMasked=true;
        push(networks,item);
    }
    return {ok:true,state:'pending',draftId:op.draftId,mode:d.mode,access:d.access,
            pricing:d.pricing,currency:d.currency,price:d.price,networks};
}
function poll(bus,now) {
    if (now<op.next)return waiting(now);
    if (!mapped(inventory(bus),op.rows))return errorReply('mapping_changed');
    // A failure after this point may mean the gateway already created a hotspot.
    op.uncertain=true;op.next=now+op.interval;persist();
    const r=setupPost('hotspots',{setupId:op.setupId});
    now=nowSeconds();
    if (now>=op.expires)return failure('recovery_required');
    if (transient(r)) {
        if (op.retries>=3)return failure('recovery_required');
        op.next=now+max(op.interval,5<<op.retries,delay(r));
        op.retries++;persist();
        return waiting(now);
    }
    const b=r.body;
    if (r.status===202){
        if (b?.status!=='authorization_pending' || type(b.interval)!='int' || b.interval<5 ||
            type(b.expiresIn)!='int'||b.expiresIn<=0)return failure('invalid_gateway_response');
        op.uncertain=false;op.retries=0;
        op.expires=min(op.expires,now+b.expiresIn);
        op.interval=b.interval;
        op.next=now+max(op.interval,delay(r));persist();
        return waiting(now);
    }
    if (r.status!==201 && r.status!==200)return rejected(r);
    const issued=checkedDraft(b);
    if (!issued)return failure('invalid_gateway_response');
    // Persist the group before returning any part of it. Never expose the
    // session, device, setup ID or gateway ticket in a draft response.
    const saved={state:'pending',owner:op.owner,session:op.session,boot,rows:op.rows,ticket:op.ticket,
        draftId:uuid(),draft:issued,original:collectOriginal(issued)};
    if(mock)saved.provider=op.provider??'Google';
    op=saved;
    persist();
    return draft(bus,false);
}
function hostAction(bus,sid,owner,action,p,now){
    const key=sha256(sid);
    const fields=action==='hostPolicy'?['hotspotId','access','pricing','approved']:
        action==='hostLogin'?['provider','newUser','registered']:[];
    if(!exact(p,fields))return errorReply('invalid_request');
    if(action==='hostLogin'){
        const r=host.login(key,owner,boot,p);
        if(!r.ok)return r;
    }
    if(action==='hostLogout')host.logout(key);
    const user=host.account(key,owner,boot);
    const router={name:cursor().get('system','@system[0]','hostname')||'OpenWrt',
                  model:'OpenWrt virtual router',timezone:'Asia/Kuala_Lumpur'};
    const view=()=>host.view(op,owner,user,router,record.pending);
    if(index(['hostState','hostLogin','hostLogout'],action)>=0)return view();
    if(!user)return errorReply('sign_in_required');
    if(!host.owns(op,owner,user))return errorReply('access_denied');
    if(action==='hostContinue'){
        if(op?.state!=='awaiting'||now>=op.expires)return errorReply('sign_in_required');
        if(!bindSession(bus,sid,owner))return errorReply('locked');
        if(!host.resumable(op))return waiting(now);
        // Rotate the local wizard capability. Never replay the cloud login
        // URL or change setupId, request UUID, polling deadline or interval.
        op.ticket=randomToken();
        delete op.opened;delete op.page;delete op.signedIn;
        persist();
        return started(now);
    }
    if(op?.state!=='completed')return errorReply('not_registered');
    if(action==='hostReport')return {...view(),...host.activity(op.summary,time())};
    if(action==='hostPolicy'){
        const r=host.edit(op.summary,p);
        if(!r.ok)return r;
        persist();
        return view();
    }
    return errorReply('invalid_request');
}
function dispatch(bus,args,secure){
    const sid=args.ubus_rpc_session, action=args.action, p=args.params;
    const owner=principal(bus,sid);
    if(!owner)return errorReply('unauthorized');
    if(!mock&&!LIVE_GATEWAY)return errorReply('gateway_disabled');
    record=loadStore(); op=record.operation??null;
    const now=nowSeconds();
    const localHost=index(['hostLogin','hostLogout','hostState','hostReport','hostPolicy','hostContinue'],action)>=0;
    if(localHost&&!mock)return errorReply('gateway_disabled');
    if(mock&&action==='hostLogout')return hostAction(bus,sid,owner,action,p,now);
    if (record.hold)return errorReply(record.hold);
    if (op&&(op.state=='starting'||op.state=='awaiting')&&now>=op.expires){
        if(op.uncertain||op.issued)return failure('recovery_required');
        stopped('sign_in_required');
        if(action!='state'&&!localHost)return errorReply('sign_in_required');
    }
    // rpcd may already have rolled back an expired transaction while the
    // service was down. Do not require the expired session to unlock it.
    if (op?.state=='applying' && now>=op.deadline && op.owner===owner &&
        !snapshot() && matches(op.original)) {
        if (op.session===sha256(sid))cleanup(bus,sid,desired());
        pending();
        if (action!='state'&&action!='resume'&&!localHost)return errorReply('rolled_back');
    }
    if(localHost)return hostAction(bus,sid,owner,action,p,now);
    const user=mock?host.account(sha256(sid),owner,boot):null;
    if(mock&&(op||action==='auth')){
        if(!user)return errorReply('sign_in_required');
        if(!host.owns(op,owner,user))return errorReply('access_denied');
    }
    if (op?.state=='completed') {
        if (action=='state'||(index(['kept','confirm'],action)>=0 && p?.draftId===op.draftId))
            return {ok:true,state:'completed'};
        return errorReply('already_registered');
    }
    if (op?.state=='conflict')return errorReply(op.reason);
    if (!bindSession(bus,sid,owner))return errorReply('locked');
    if(op?.state=='applying'){
        if(op.applyBoot!==boot)return errorReply('recovery_required');
        if(now>=op.deadline){
            const r=finish(bus,sid,false);
            if(!r.ok)return r;
            if(action!='state')return errorReply('rolled_back');
        }else{
            if(action=='state'&&exact(p,[]))return applying(now);
            if(exact(p,['draftId'])&&p.draftId===op.draftId){
                if(action=='confirm'||action=='rollback')return finish(bus,sid,action=='confirm');
                if(action=='apply')return applying(now);
            }
            return errorReply('busy');
        }
    }
    const ticket=op?.ticket&&exact(p,['ticket'])&&p.ticket===op.ticket;
    if (action=='state'&&exact(p,[])){
        if (op?.state=='awaiting')return waiting(now);
        if (op)return {ok:true,state:op.state};
        const rows=inventory(bus);
        if (!length(rows))return errorReply('invalid_hardware');
        const reason=available(record,record.credential?null:device(bus,rows));
        return reason?errorReply(reason):{ok:true,state:record.pending?'starting':'idle'};
    }
    if(op?.state=='pending'){
        if ((action=='resume'&&exact(p,[]))||(action=='poll'&&ticket))return draft(bus,false);
        if(!exact(p,['draftId'])||p.draftId!==op.draftId)return errorReply('already_registered');
        if(action=='reveal'&&secure)return draft(bus,true);
        if(action=='apply')return stage(bus,sid);
        if(action=='kept'&&!snapshot()&&matches(desired())&&mapped(inventory(bus),op.rows))return completed();
        return errorReply('not_registered');
    }
    if(action=='discard'){
        if(op?.uncertain||op?.issued)return errorReply('retry_required');
        if(!ticket&&(!exact(p,[])||(op&&op.state!='starting')))return errorReply('sign_in_required');
        if(op){op=null;persist();}
        return {ok:true,state:'idle'};
    }
    if (action=='auth'&&exact(p,[]))return start(bus,sid,owner,now,user);
    if (op?.state!='awaiting')return errorReply('sign_in_required');
    if (action=='poll')return ticket?poll(bus,now):errorReply('sign_in_required');
    if (mock && action=='mockDetails' && ticket && !op.opened){
        op.opened=true;op.page=randomToken();persist();
        return {ok:true,page:op.page,bands:map(op.rows,r=>r.band),timezone:op.request.timezone,
                model:'OpenWrt virtual router'};
    }
    if (mock && (action=='mockSignIn'||action=='mockCreate')){
        const r=action=='mockSignIn'?signIn(p):wizardCreate(p);
        if(r.ok)persist();
        return r;
    }
    return errorReply('invalid_request');
}
function handle(bus,args,secure){
    if(busy)return errorReply('busy');
    busy=true;
    let r;
    try {r=dispatch(bus,args,secure);}
    catch(e){r=errorReply('storage_error');}
    busy=false;
    return r;
}

loop.init();
const server=connect(), checks=connect();
if (mock||LIVE_GATEWAY) {
    try {
        initStore(mock?'/etc/simplify-mock':'/etc/simplify-private');
        record=loadStore();op=record.operation??null;
        recoverBoot(checks);
    }catch(e){exit(1);}
}
const endpoint=server.publish(objectName,{
    call:{args:{ubus_rpc_session:'',action:'',params:{}},call:function(req){
        return handle(checks,req.args,false);
    }},
    // Only the local, TLS-checked LuCI controller calls this method. No
    // browser ACL grants it, and all web RPCs inject ubus_rpc_session.
    reveal:{args:{ubus_rpc_session:'',session:'',draftId:''},call:function(req){
        if(exists(req.args,'ubus_rpc_session'))return errorReply('unauthorized');
        return handle(checks,{ubus_rpc_session:req.args.session,action:'reveal',
            params:{draftId:req.args.draftId}},true);
    }}
});
if(!endpoint)exit(1);
loop.run();
