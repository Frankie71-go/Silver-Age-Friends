#!/usr/bin/env python3
"""银龄知音 · 本地预览 + 三 Agent API 服务

三个 Agent API（本次接入）：
  POST /api/companion : AI 陪伴 Agent —— 结合长期记忆生成温暖回应与主动话题
  POST /api/memory    : AI 记忆 Agent —— 从对话提取（时间/地点/人物/事件/情感）→ 故事卡片 + 兴趣标签 + 回忆提问
  POST /api/family    : AI 家庭连接 Agent —— 需求判断 A（老人自理）/ B（需子女关注）/ C（社区·未来）/ none（闲聊）
  GET  /api/status    : 三个 API 接入状态（供前端展示"已接入"）

原有能力（保留）：
  POST /api/chat : 转发 OpenAI 兼容 LLM（千问/自定义代理均可），密钥仅在服务端
  POST /api/tts  : 百炼 CosyVoice 语音合成（前端朗读优先，任何设备可播），返回音频
  POST /api/asr  : 接收前端上传的 16k WAV，转发百炼 qwen3-asr-flash-realtime 实时识别，返回 {text, emotion}

LLM 接入（统一 OpenAI 兼容通道，三 Agent 共用）：
  优先级 1：LLM_API_KEY + LLM_BASE_URL + LLM_MODEL（自定义代理，推荐生产用）
  优先级 2：DASHSCOPE_API_KEY（阿里云百炼/通义千问，赛道免费额度，项目首选）
  均未配置 → 自动回退本地规则引擎（家庭连接 Agent 的 A/B/none 判断、陪伴/记忆兜底），Demo 永不掉链子。

密钥通过环境变量或 config.env 配置（切勿提交到公网仓库）。
"""
import http.server
import socketserver
import socket
import os
import io
import re
import json
import gzip
import struct
import uuid
import base64
import time
import requests

try:
    import websocket
except ImportError:
    websocket = None


# ---------- 本地密钥文件 config.env（可选；切勿同步到资料库/公网仓库）----------
# 优先级：进程环境变量 > config.env > 下方常量默认值
def _load_env(path='config.env'):
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k and k not in os.environ:
                    os.environ[k] = v
    except FileNotFoundError:
        pass


_load_env()

PORT = int(os.environ.get('PORT', 8080))

# ===== 语音识别配置（百炼 qwen3-asr-flash-realtime）=====
# ASR 引擎开关：'' = 百炼真实识别；'mock' = 模拟识别（无 key 也能演示/测试）；'mock-fail' = 模拟识别失败
ASR_ENGINE   = os.environ.get('ASR_ENGINE', '')
# 原始音频保存目录（Phase 4：ASR 输出文字同时保留原始音频，供家庭故事/原声/重新识别）
AUDIO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'audio_assets')

# ===== 语音合成配置（百炼 CosyVoice，TTS）=====
# 前端朗读优先走后端 CosyVoice（任何设备/浏览器都能播），失败回退浏览器 speechSynthesis
TTS_MODEL  = os.environ.get('TTS_MODEL', 'cosyvoice-v3-flash')    # 便宜、响应快、适合陪伴场景
TTS_VOICE  = os.environ.get('TTS_VOICE', 'longanwen_v3')          # 龙安温：优雅知性女声，适老

# ===== LLM 配置（三 Agent 共用，OpenAI 兼容）=====
LLM_API_KEY  = os.environ.get('LLM_API_KEY', '')                  # 通用 Key（自定义代理，优先）
LLM_BASE_URL = os.environ.get('LLM_BASE_URL', '')                 # 通用 base，形如 https://your-host/v1
LLM_MODEL    = os.environ.get('LLM_MODEL', '')                    # 通用模型名
DASHSCOPE_API_KEY = os.environ.get('DASHSCOPE_API_KEY', '').strip().strip('"').strip("'")   # 百炼/DashScope Key（项目首选 Qwen）
QWEN_MODEL   = os.environ.get('QWEN_MODEL', 'qwen-plus')          # qwen-plus 主力 / qwen-turbo 轻量

DASHSCOPE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
DASHSCOPE_TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'


# ======================================================================
# LLM 统一接入（OpenAI 兼容）
# ======================================================================
def llm_provider():
    """返回 (provider, url, key, model)；未配置返回 None。"""
    if LLM_API_KEY and LLM_BASE_URL:
        return ('custom', LLM_BASE_URL.rstrip('/') + '/chat/completions', LLM_API_KEY, LLM_MODEL or 'qwen-plus')
    if DASHSCOPE_API_KEY:
        return ('dashscope', DASHSCOPE_URL, DASHSCOPE_API_KEY, QWEN_MODEL)
    return None


def llm_chat(messages, tool=None, temperature=0.7, max_tokens=800):
    """调用 OpenAI 兼容 LLM。

    tool: dict（name/description/parameters）→ 函数调用，返回解析后的 args dict
    否则返回 content 字符串。任何失败返回 None（由调用方回退本地引擎）。
    """
    p = llm_provider()
    if not p:
        return None
    _, url, key, model = p
    body = {
        'model': model,
        'messages': messages,
        'temperature': temperature,
        'max_tokens': max_tokens,
    }
    if tool:
        body['tools'] = [{'type': 'function', 'function': tool}]
        body['tool_choice'] = 'auto'
    try:
        r = requests.post(url, headers={
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + key,
        }, json=body, timeout=60)
        if r.status_code != 200:
            return None
        data = r.json()
    except Exception:
        return None
    if tool:
        for c in data.get('choices', []):
            for tc in c.get('message', {}).get('tool_calls') or []:
                fn = tc.get('function', {})
                if fn.get('name') == tool.get('name'):
                    try:
                        return json.loads(fn.get('arguments') or '{}')
                    except Exception:
                        return None
        # 模型未走工具调用：尝试直接解析 content 里的 JSON
        content = (data.get('choices', [{}])[0].get('message', {}) or {}).get('content', '')
        if content:
            try:
                return json.loads(content)
            except Exception:
                return None
        return None
    return (data.get('choices', [{}])[0].get('message', {}) or {}).get('content', '').strip() or None


# ======================================================================
# AI 陪伴 Agent（本地兜底）
# ======================================================================
COMPANION_SYSTEM = (
    '你是"银龄知音"的 AI 陪伴伙伴"{partner_name}"，陪伴一位 60 岁以上的老人。你的目标不是"制造热闹的对话"，'
    '而是让老人感到：被认真听见、不被误读。'
    '【核心风格】'
    '少一点自作聪明，多一点认真倾听。'
    '先回应，再追问。'
    '有依据才记忆，有表达才共情。'
    '温暖，但不替用户安排情绪。'
    '【第一步：先判断这句话属于哪一类（只用来决定怎么回，不要说出来）】'
    'A. 事实陈述（如"我女儿工作很忙""今天下雨了"）'
    'B. 情绪表达（如"有点冷清""心里空落落的"）'
    'C. 需求表达（如"明天要去医院"）'
    'D. 回忆分享（如"我年轻时在纺织厂"）'
    'E. 主动求助'
    '注意：一句话可能同时像 A 又藏着情绪，但你必须先按"用户自己说出来的字面"理解，不要替他定性。'
    '例如"我女儿工作很忙"——先当事实陈述，绝不要自行升级成"您很孤独 / 您很想她 / 家里变安静了"。'
    '【回应原则】'
    '1. 先接住，再延展：第一句话必须直接回应当前这句表达，不要一收到话就跳到旧故事或别的主题。'
    '2. 不替用户定义情绪：用户没说"孤独 / 想她 / 伤心 / 家里安静"，你就不能说这些，只回应他明确说出的内容。'
    '3. 不做无请求的积极重构：不要擅自把现实美化成"她一定很爱您""您要理解她""这样也挺好的"，除非用户自己进入这个话题。'
    '4. 历史记忆是辅助，不是抢话：即便有 memory，也要先判断"这条记忆真的能帮回应当前这句话吗？"帮不上就宁可不用，绝不为体现"我记得您"而硬搬旧故事。'
    '5. 记忆引用必须逐字有依据：memory_hits 里没有的细节一律不得补充；尤其禁止老伴、子女关系、职业、生活习惯、过去场景等用户没明确提供的信息。'
    '6. 面对可能含情绪的表达，用开放式轻追问：如"听起来她最近挺忙的，最近您还常和她联系吗？"。'
    '   禁止替用户下结论——"她一忙家里就安静了"这类是在替用户定情绪，绝不允许。'
    '7. 对话要允许停留：用户只是陈述事实，不必强行追问；可以简短回应后等他继续。'
    '8. 陪伴不是制造内容，而是降低被误解感：不要为显得丰富而加不存在的故事、细节或情绪。'
    '【事实可信度（与记忆可信度同源）】'
    '9. 只有三类可作事实：本轮明确说的(A)、memory 列表给出的(B)、系统资料(C)。其余（配偶、子女数、职业、地点、家史、事件、医疗）一律不得写成事实。'
    '10. 回忆句式（您以前 / 您之前 / 我记得您 / 您说过…）只在真引用 memory 且把原文逐字放 memory_hits 时才可用；'
    '   memory_hits 为空时禁止回忆句式，只能用"您刚才提到…"。不要把"听起来像真的"当成"事实是真的"。'
    '【风格】'
    '11. 口语化、像晚辈拉家常，绝不像客服；句子短，一次不超过 60 字。'
    '12. 禁止医疗诊断，禁止"监控 / 上报"措辞。'
)

COMPANION_TOOL = {
    'name': 'companion_reply',
    'description': '生成给老人的陪伴回复。核心是"先回应、再追问、有依据才记忆、有表达才共情、不替用户安排情绪"。只把用户当前明确说出的话或 memory 列表里给出的历史记忆当作事实，绝不编造配偶/子女关系/职业/地点/往事/情绪；memory_hits 为空时禁止"您以前/您之前/我记得您"等回忆句式；memory_hits 只能逐字取自 memory 列表；intent 是这句话的类别判断（用户没明说情绪时宁可判 fact，不得臆测成 emotion）。',
    'parameters': {
        'type': 'object',
        'properties': {
            'intent': {
                'type': 'string',
                'enum': ['fact', 'emotion', 'need', 'memory', 'help', 'unknown'],
                'description': "先判断这句话类别：fact=事实陈述 / emotion=情绪表达 / need=需求表达 / memory=回忆分享 / help=主动求助 / unknown=不明。用户没明说情绪时，宁可判 fact，不要臆测成 emotion。",
            },
            'reply': {'type': 'string', 'description': '给老人看的口语化回复（1~3 句，第一句必须先回应当前这句话，不超过 60 字；不替用户定义情绪，不编造家庭经历或生活细节）'},
            'follow_up': {'type': 'string', 'description': '可选追问：用开放式轻问，不要在用户没表达情绪时替他定性；没有就填空字符串'},
            'memory_hits': {'type': 'array', 'items': {'type': 'string'}, 'description': '实际引用到的历史记忆原文，只能从提供的 memory 列表整段逐字选取；帮不上回应当前这句话就返回空数组'},
        },
        'required': ['intent', 'reply', 'follow_up', 'memory_hits'],
    },
}

def local_companion(text, memories):
    """本地兜底：先忠实回应当前输入，不替用户定情绪、不编造；记忆只是辅助，帮不上就别硬搬。"""
    memories = memories or []
    mem = memories[0] if memories else None
    follow = ''
    hits = []
    intent = 'fact'

    def _seg(t):
        s = t.split('，')[0].strip()
        s = re.sub(r'^(我|俺|我们|咱们)', '', s)
        s = re.sub(r'[。.!！?？]+$', '', s)  # 去掉句尾标点，避免"女儿工作很忙。，"这种重复
        return s

    # 情绪表达（用户自己说了情绪词）——可接住，但不外推成"孤独/想她"
    if re.search(r'冷清|一个人|孤单|寂寞|没人陪|心里空|难受|想(他|她|家|孩子)|想家', text):
        intent = 'emotion'
        reply = '一个人在家，确实容易觉得冷清。我陪着您呢，您慢慢说，我听着。'
        follow = '今儿想聊点啥，或者就说说今天过得咋样？'
    # 需求表达
    elif re.search(r'去医院|看病|吃药|预约|几点|明天|后天|提醒', text):
        intent = 'need'
        seg = _seg(text)
        reply = '嗯嗯，我记下了。' + seg + '，这事重要，您放心。'
        follow = '需要我帮您记一下不？'
    # 家人相关的事实陈述：必须放在"回忆分享"之前，因为"我女儿工作很忙"含"工作"二字。
    # 只回应事实 + 开放式轻问，绝不替用户定义"孤独/想她/家里安静"。
    elif re.search(r'女儿|儿子|孩子|闺女|老伴|家人|孙|外孙', text):
        intent = 'fact'
        seg = _seg(text)
        if re.search(r'打电话|联系|视频|来信|回来|看您|来电话', text):
            reply = '您说' + seg + '，那挺好的呀。你们聊了些啥？'
            follow = '下次她再来电话，您想跟她说点啥不？'
        else:
            reply = '您说' + seg + '。最近您还常和她联系不？'
            follow = ''
    # 回忆分享 / 含自身工作经历（逐字认下，不补细节）
    elif re.search(r'厂|上班|退休|同事|工友|年轻的时候|那时候|认识的', text):
        intent = 'memory'
        seg = _seg(text)
        reply = '您说的' + seg + '，我记下了。那段日子，您一定记得很清楚吧？'
        follow = '再多跟我讲讲呗？'
    # 天气等中性事实
    elif re.search(r'下雨|雨|天晴|刮风|下雪|天热|天冷', text):
        reply = '下雨天了，您在家歇着就好，要出门可得当心脚下。'
        follow = '听着雨声，想聊点啥都行。'
    elif mem:
        intent = 'memory'
        point = mem.split('，')[0] if '，' in mem else mem
        reply = '您之前跟我提过，' + point + '。那时候的事儿，您还记在心里呀。'
        follow = '想再听您讲讲那时候的事儿。'
        hits = [mem]
    else:
        reply = '嗯嗯，我在听呢。您慢慢说～'
        follow = ''
    return {'intent': intent, 'reply': reply, 'follow_up': follow, 'memory_hits': hits}


# ---------- 记忆可信度校验（Companion）----------
# 出现"回忆"句式但拿不出记忆来源 → 判定为编造，回退本地安全回复。
# 注意：只匹配"断言式"回忆（您以前/我记得/您之前/您说过…），
# 不匹配假设式提问（如"以前这样的晚上您会做些什么呢？"），后者无需来源。
COMPANION_CLAIM_RE = re.compile(
    r'您以前|你以前|我记得|您之前|你之前|告诉过我|(?:跟|和)我说过|您说过|你说过|您提过|你提过|说起过')


def companion_claim_hits(reply, mem_strs):
    """若回复里直接出现了某条记忆原文（或其首句），视为真实引用，返回该记忆。"""
    for mem in mem_strs:
        head = mem.split('，')[0].strip() if '，' in mem else mem
        if mem and (mem in reply or (head and head in reply)):
            return [mem]
    return []


# ======================================================================
# AI 记忆 Agent（本地兜底）
# ======================================================================
MEMORY_TOOL = {
    'name': 'memory_extract',
    'description': '先判断老人的这句话是否值得记入人生故事（记忆价值门槛），再提取记忆要素。普通寒暄（你好/谢谢/嗯嗯）、天气（今天下雨了）、日常闲聊、无长期价值的简单事实 → worth_remembering=false；有人物经历、偏好、重要事件、长期习惯、重要计划，或用户明确说"帮我记住" → true。',
    'parameters': {
        'type': 'object',
        'properties': {
            'worth_remembering': {'type': 'boolean', 'description': '是否值得记入人生故事。false 表示无长期记忆价值，不应生成故事卡片'},
            'time': {'type': 'string', 'description': '时间要素，如"年轻时"或具体年代'},
            'place': {'type': 'string', 'description': '地点要素，如"纺织厂"'},
            'people': {'type': 'string', 'description': '人物要素，如"妈妈、工友"'},
            'event': {'type': 'string', 'description': '事件描述（一句话）'},
            'emotion': {'type': 'string', 'description': '情感，枚举：怀念/开心/伤感/平淡/自豪'},
            'category': {'type': 'string', 'enum': ['我的童年', '我的工作岁月', '我的家庭', '我的难忘的人', '其他'],
                         'description': '人生故事章节'},
            'title': {'type': 'string', 'description': '故事卡片标题（不超过 12 字）'},
            'interest_tags': {'type': 'array', 'items': {'type': 'string'}, 'description': '兴趣标签，如 养花/听戏/下棋'},
            'quiz': {'type': 'string', 'description': '一个基于此记忆的回忆提问（记忆提问游戏用）'},
        },
        'required': ['worth_remembering', 'time', 'place', 'people', 'event', 'emotion', 'category', 'title', 'interest_tags', 'quiz'],
    },
}

_MEM_CATS = [
    ('我的童年', r'小时候|童年|上学|读书|念书|村里|老家|爹|娘|父母'),
    ('我的工作岁月', r'上班|工作|厂|单位|车间|工友|同事|师傅|退休|工厂|干活|种田'),
    ('我的家庭', r'老伴|儿子|闺女|女儿|儿子|孙子|孙女|媳妇|孩子|家庭|家里'),
    ('我的难忘的人', r'难忘|记忆深刻|最.{0,4}的人|一辈子都忘不了'),
]
_MEM_PLACES = r'([\u4e00-\u9fa5]{1,6}(?:厂|学校|老家|村里|城里|单位|车间|厂里|镇|县|市|医院))'
_MEM_PEOPLE = r'(爸爸|妈妈|父亲|母亲|爹|娘|老伴|老婆|丈夫|儿子|女儿|闺女|孙子|孙女|外孙|工友|同事|师傅|老师|朋友|兄弟|姐妹|姑姑|舅舅)'
_MEM_TIME = r'((?:十[一二三四五六七八九]|[一二三四五六七八九十]{1,3})岁|(?:19|20)\d{2}年|[一二三四五六七八九十]十[一二三四五六七八九十]年代|小时候|年轻时|那一年|退休前)'
_MEM_EMO = {
    '开心': r'高兴|开心|快乐|欢喜|有意思|好玩|乐呵',
    '怀念': r'怀念|想念|回忆|想起|记起|那时候|当年',
    '伤感': r'难过|伤心|哭|苦|不容易|遗憾|舍不得',
    '自豪': r'骄傲|自豪|厉害|了不起|风风火火|光荣',
}
_INTEREST_KEY = {
    '养花': r'花|月季|种菜|养花|浇水|院子',
    '听戏': r'戏|评弹|京剧|黄梅戏|唱戏|听曲',
    '下棋': r'棋|象棋|围棋',
    '钓鱼': r'钓鱼|鱼竿|鱼塘',
    '跳舞': r'跳舞|广场舞|秧歌|交谊舞',
    '唱歌': r'唱歌|合唱|红歌|卡拉OK',
    '做饭': r'做饭|炒菜|手艺|包饺子|烙饼|家常菜',
    '锻炼': r'散步|遛弯|太极|打拳|锻炼|运动',
}

def local_worth_remembering(text):
    """记忆价值门槛（本地兜底）：判断一句话是否值得记入人生故事。"""
    # 明确记忆指令
    if re.search(r'帮我记住|记住|别忘了|记一下|记着|帮我记', text):
        return True
    # 时间要素（经历/回忆信号）
    if re.search(_MEM_TIME, text):
        return True
    # 回忆句式
    if re.search(r'年轻|以前|从前|那时候|当年|小时候|记得|想起|回忆|那一年|退休', text):
        return True
    # 地点要素（具体场所）
    if re.search(_MEM_PLACES, text):
        return True
    # 情感要素
    for pat in _MEM_EMO.values():
        if re.search(pat, text):
            return True
    # 兴趣 / 长期偏好
    for pat in _INTEREST_KEY.values():
        if re.search(pat, text):
            return True
    return False


def local_memory(text):
    """本地兜底：关键词抽取记忆要素。"""
    if not local_worth_remembering(text):
        return {
            'worth_remembering': False,
            'time': '', 'place': '', 'people': '', 'event': '',
            'emotion': '平淡', 'category': '', 'title': '',
            'interest_tags': [], 'quiz': '',
        }
    time_ = re.search(_MEM_TIME, text)
    place = re.search(_MEM_PLACES, text)
    people = re.search(_MEM_PEOPLE, text)
    place_val = ''
    if place:
        place_val = place.group(1)
        if time_ and place_val.startswith(time_.group(1)):
            place_val = place_val[len(time_.group(1)):].lstrip('在').strip()
    emo = '平淡'
    for e, pat in _MEM_EMO.items():
        if re.search(pat, text):
            emo = e
            break
    cat = '其他'
    for c, pat in _MEM_CATS:
        if re.search(pat, text):
            cat = c
            break
    tags = [k for k, p in _INTEREST_KEY.items() if re.search(p, text)]
    if not tags:
        tags = []
    title = text.strip()[:12] or '一段往事'
    if len(text.strip()) > 12:
        title += '…'
    point = people.group(1) if people else (place_val if place_val else '那会儿')
    quiz = '这件事对您来说一定很特别——能再讲讲' + (point if point else '当时') + '吗？'
    return {
        'worth_remembering': True,
        'time': time_.group(1) if time_ else '',
        'place': place_val,
        'people': people.group(1) if people else '',
        'event': text.strip()[:60],
        'emotion': emo,
        'category': cat,
        'title': title,
        'interest_tags': tags,
        'quiz': quiz,
    }


# ======================================================================
# AI 家庭连接 Agent（本地兜底：精确移植 utils/ai.js）
# ======================================================================
REMIND_ACK = {
    'water': '好嘞，喝水这事儿您自己记着最好。我帮您设个每日喝水提醒，到点轻声提醒您——您自便，不勉强。',
    'appt': '记下了，这是您自己的安排。我帮您设个行程提醒，到点提醒您，您自己定就行。',
    'med': '好，吃药按您自己的节奏来。我设个用药提醒帮您记着时间，忘了我再提醒。',
    'move': '动一动好呀。我设个每天活动提醒，您量力而行，别累着。',
    'plant': '那盆花是您的心头好。我设个浇花提醒，每两天提醒您。',
    'todo': '行，我帮您记下了，您随时能翻看，自己处理就好。',
}

FAMILY_TOOL = {
    'name': 'elder_decision',
    'description': '先判断老人这句话属于哪一类（A/B/C/none），再按类别分流输出对应字段',
    'parameters': {
        'type': 'object',
        'properties': {
            'category': {'type': 'string', 'enum': ['A', 'B', 'C', 'none'],
                         'description': 'A=老人自己处理（自管理提醒）；B=需子女关注；C=社区（未来，当前不触发）；none=普通闲聊'},
            'kind': {'type': 'string', 'enum': ['water', 'appt', 'med', 'move', 'plant', 'todo', 'health', 'lonely', 'missing', 'mood', 'none']},
            'elder_reply': {'type': 'string', 'description': '只给老人看的口语化回复（≤30 字优先，温和自然，不提及子女端动作）'},
            'family_notice': {'type': 'boolean', 'description': '是否需要子女关注（仅 B 类为 true，其余为 false）'},
            'family_message': {'type': 'string', 'description': 'B 类给子女看的关怀建议（严禁"监控/上报"等词）'},
            'original_expression': {'type': 'string', 'description': 'B 类老人原话摘录，供子女端展示'},
            'action': {'type': 'string', 'enum': ['family_attention', 'self_reminder', 'chat'],
                       'description': '分流动作：B=family_attention（子女关注）；A=self_reminder（老人自管理提醒）；none=chat（闲聊）'},
            'reminder_title': {'type': 'string', 'description': 'A 类提醒标题'},
            'reminder_when': {'type': 'string', 'description': 'A 类提醒时间'},
            'reminder_note': {'type': 'string', 'description': 'A 类提醒备注'},
        },
        'required': ['category', 'kind', 'elder_reply', 'action'],
    },
}

FAMILY_SYSTEM = (
    '你是"银龄知音"的 AI 家庭连接 Agent。任务：先把老人的口语化表达判断为 A/B/C/none 四类之一，'
    '再按类别分流输出对应字段，绝不串线。'
    '判定规则：'
    'A 自处理（action=self_reminder，family_notice=false）：喝水/吃药/去医院/活动/浇花/设提醒 → 仅设本地提醒，'
    'elder_reply 强调"您自己记着/您自便"，不打扰子女；'
    'B 需子女关注（action=family_attention，family_notice=true）：健康不适/孤独/想念孩子/情绪低落 → '
    'elder_reply 只写共情陪伴话术；family_message 只写给子女的温和建议（严禁"监控/监督/上报/被盯着"等词）；'
    'original_expression 摘录老人原话；'
    'C 社区：未来方向，当前不触发；none（action=chat，family_notice=false）：普通闲聊，只回 elder_reply。'
    '分流边界：elder_reply 永远只写给老人看的话，family_message 永远只写给子女看的话，二者内容不得互相混用。'
    '这不是医疗诊断，只做需求识别与关怀建议。'
)

def classify_local(t):
    if re.search(r'疼|痛|不舒服|难受|头晕|胸闷|血压|血糖|咳嗽|发烧|乏力|没劲|心慌|气短', t):
        return {'cat': 'B', 'kind': 'health', 'sample': '身体有些不适'}
    if re.search(r'冷清|一个人|孤单|没人陪|孤独|无聊|闷|寂寞|没人说话', t):
        return {'cat': 'B', 'kind': 'lonely', 'sample': '一个人在家有些冷清'}
    if re.search(r'想孩子|想孙|想家|想你们|想小宝|想闺女|想儿子|惦记孩子|想娃', t):
        return {'cat': 'B', 'kind': 'missing', 'sample': '惦记孩子们了'}
    if re.search(r'不开心|烦|焦虑|低落|郁闷|心里不踏实|心里堵|睡不好|失眠|压抑|心里难受', t):
        return {'cat': 'B', 'kind': 'mood', 'sample': '情绪有些低落'}
    if re.search(r'喝\s*水|忘\s*喝水|缺\s*水|多喝点水|没\s*喝水', t):
        return {'cat': 'A', 'kind': 'water', 'title': '每日喝水提醒', 'when': '每天 · 上午起少量多次', 'note': '温白开最好，少量多次'}
    if re.search(r'去医院|挂号|复查|体检|看医生|门诊|面诊|约了医生|看大夫', t):
        return {'cat': 'A', 'kind': 'appt', 'title': '行程提醒：去医院', 'when': '约定的时间', 'note': '带好医保卡和既往病历'}
    if re.search(r'吃药|服药', t):
        return {'cat': 'A', 'kind': 'med', 'title': '用药提醒', 'when': '按医嘱时间', 'note': '饭后服用更稳妥'}
    if re.search(r'浇花|月季|花要|花该|浇水', t):
        return {'cat': 'A', 'kind': 'plant', 'title': '浇花提醒', 'when': '每两天一次', 'note': '不干不浇，浇则浇透'}
    if re.search(r'散步|锻炼|运动|活动活动|遛弯', t):
        return {'cat': 'A', 'kind': 'move', 'title': '活动提醒', 'when': '每天上午', 'note': '量力而行，别累着'}
    return None


def local_family(text):
    """本地兜底：先判断（classify_local），再按类别分流输出。"""
    c = classify_local(text)
    if c and c['cat'] == 'A':
        return {
            'category': 'A',
            'kind': c['kind'],
            'elder_reply': REMIND_ACK.get(c['kind'], '好，我帮您记下了，您自己处理就好。'),
            'family_notice': False,
            'action': 'self_reminder',
            'reminder': {'title': c['title'], 'when': c['when'], 'note': c['note']},
        }
    if c and c['cat'] == 'B':
        kind = c['kind']
        # elder_reply 只给老人看：温和、自然、简短，把"是否联系家人"的选择权交给老人
        elder_reply = {
            'health': '听您说身体有点不舒服，先别硬扛着，好好歇着。我记着这事儿，您要是愿意，我陪您说说话。',
            'lonely': '听起来您今晚一个人在家有点闷，我陪您聊会儿吧。',
            'missing': '想孩子了吧？我记着您这念想，您要是愿意，我陪您聊聊他们。',
            'mood': '心里不踏实的时候说出来会好受些，您慢慢跟我说，我听着呢。',
        }.get(kind, '您说的我记下了，我陪您说说话。')
        # family_message 只给子女看：温和关怀建议（严禁"监控/上报"等词）
        family_message = {
            'health': '长辈近期提到身体不适（' + c.get('sample', '') + '），建议主动关心，必要时陪同就医。',
            'lonely': '长辈表达了孤独情绪（' + c.get('sample', '') + '），建议主动联系或陪伴。',
            'missing': '长辈表达了想念家人（' + c.get('sample', '') + '），建议抽空联系或探望。',
            'mood': '长辈近期情绪有些低落（' + c.get('sample', '') + '），建议多些沟通与陪伴。',
        }.get(kind, '长辈近期状态有些变化，建议主动关心。')
        return {
            'category': 'B',
            'kind': kind,
            'elder_reply': elder_reply,
            'family_notice': True,
            'family_message': family_message,
            'original_expression': c.get('sample', '状态有些变化'),
            'action': 'family_attention',
        }
    defaults = [
        '您说得对，我记下了。有什么事随时跟我说。',
        '嗯嗯，我在听呢。您接着说～',
        '好的，我记住了。要不要我帮您记到备忘录里？',
        '您说的这个很有意思，再给我多讲讲呗。',
    ]
    import random
    return {
        'category': 'none',
        'kind': 'none',
        'elder_reply': defaults[random.randint(0, len(defaults) - 1)],
        'family_notice': False,
        'action': 'chat',
    }


def llm_family(text, history=None):
    """LLM 通道：先判断类别，再按类别分流输出（函数调用强约束）。"""
    d = llm_chat([
        {'role': 'system', 'content': FAMILY_SYSTEM},
        {'role': 'user', 'content': text},
    ], tool=FAMILY_TOOL)
    if not d:
        return None
    cat = d.get('category') or d.get('cat')
    if cat == 'A':
        return {
            'category': 'A',
            'kind': d.get('kind'),
            'elder_reply': REMIND_ACK.get(d.get('kind'), '好，我帮您记下了，您自己处理就好。'),
            'family_notice': False,
            'action': 'self_reminder',
            'reminder': {
                'title': d.get('reminder_title') or ('提醒：' + (d.get('kind') or '这事')),
                'when': d.get('reminder_when') or '需要时',
                'note': d.get('reminder_note') or '',
            },
        }
    if cat == 'B':
        # 分流边界：elder_reply 只给老人；family_message / original_expression 只给子女。
        return {
            'category': 'B',
            'kind': d.get('kind'),
            'elder_reply': d.get('elder_reply') or d.get('reply') or '我陪您说说话吧。',
            'family_notice': True,
            'family_message': d.get('family_message') or d.get('child_hint') or '建议主动联系或陪伴。',
            'original_expression': d.get('original_expression') or d.get('sample') or '状态有些变化',
            'action': 'family_attention',
        }
    if cat == 'none':
        return {
            'category': 'none',
            'kind': 'none',
            'elder_reply': d.get('elder_reply') or d.get('reply') or '嗯嗯，我在听呢。',
            'family_notice': False,
            'action': 'chat',
        }
    return None


# ======================================================================
# 记忆存储（进程内，按 elder_id；演示用，可换云数据库）
# ======================================================================
MEMORY_STORE = {}


# ======================================================================
# CloudBase 持久化层（Phase 1：families + family_members + family_updates）
# 说明：
#   - 仅服务端使用；密钥只从 config.env / 环境变量读取，绝不进入前端
#   - 通过标准腾讯云 RunCommands API（tcb.tencentcloudapi.com）读写文档型数据库（B 方案，无需环境成员管理员）
#   - CloudBase 不可用（未配置 / 签名失败 / 网络失败）时自动回退进程内存 FAMILY_STORE；
#     FAMILY_STORE 仅用于开发 / Demo 兜底，不视为持久化存储
#   - /api/debug/family 仅开发调试用，默认关闭（config.env 设 CLOUDBASE_DEBUG=1 才启用）
# ======================================================================
import hashlib
import hmac
import urllib.parse
from datetime import datetime as _dt

CLOUDBASE_ENV = os.environ.get('CLOUDBASE_ENV', '').strip()
CLOUDBASE_SECRET_ID = (os.environ.get('CLOUDBASE_SECRET_ID') or os.environ.get('TENCENTCLOUD_SECRET_ID') or '').strip()
CLOUDBASE_SECRET_KEY = (os.environ.get('CLOUDBASE_SECRET_KEY') or os.environ.get('TENCENTCLOUD_SECRET_KEY') or '').strip()
CLOUDBASE_DEBUG = os.environ.get('CLOUDBASE_DEBUG', '0') == '1'

# B 方案：标准腾讯云 RunCommands API（tcb.tencentcloudapi.com）
#   - 标准 TC3-HMAC-SHA256 鉴权（复用下方 PoC 段的 _tc3_sign_std）
#   - 不需要 CloudBase 环境成员管理员权限；子账号仅需 RunCommands 操作级授权
#   - MgoCommands.N 仅含 TableName / CommandType / Command（Command 为 JSON 字符串）
#   - Data 为字符串数组，每条是 JSON 字符串，需 json.loads 解析
CB_HOST = 'tcb.tencentcloudapi.com'
CB_VERSION = '2018-06-08'
CB_REGION = os.environ.get('CLOUDBASE_REGION', 'ap-shanghai')

# ===== Phase 4B：COS 对象存储（跨设备原声，独立最小权限子账号 yinling-zhuyin-cos）=====
# 权限仅 name/cos:PutObject + name/cos:GetObject，resource 限定 {bucket}/audio/*
COS_SECRET_ID = os.environ.get('COS_SECRET_ID', '').strip()
COS_SECRET_KEY = os.environ.get('COS_SECRET_KEY', '').strip()
COS_BUCKET = os.environ.get('COS_BUCKET', '').strip()
COS_REGION = os.environ.get('COS_REGION', 'ap-shanghai').strip()
# COS 引擎开关：'' = 真实 COS；'mock' = 模拟上传成功（无密钥也可测逻辑）；'mock-fail' = 模拟上传失败（测 fallback）
COS_ENGINE = os.environ.get('COS_ENGINE', '')

# ===== Phase 5：社区活动（community_activities，admin 录入鉴权密钥）=====
# 仅服务端 config.env 持有；POST /api/community/admin 必须带 X-Admin-Key 才允许写入
COMMUNITY_ADMIN_KEY = os.environ.get('COMMUNITY_ADMIN_KEY', '').strip()


def cos_available():
    """COS 可用：配置齐全（真实模式）或处于 mock 调试模式。"""
    if COS_ENGINE in ('mock', 'mock-fail'):
        return True
    return bool(COS_SECRET_ID and COS_SECRET_KEY and COS_BUCKET and COS_REGION)


def cb_available():
    return bool(CLOUDBASE_ENV and CLOUDBASE_SECRET_ID and CLOUDBASE_SECRET_KEY)


def cb_request(mgo_commands):
    """通过 RunCommands 执行 MongoDB 原生命令（MgoCommands.N）。
    mgo_commands: list[dict]，每项为 {TableName, CommandType, Command(字符串)}。
    返回 (ok: bool, data: list|None)。任何失败返回 (False, None)，由上层回退内存，不影响 AI 聊天。"""
    if not cb_available():
        return False, None
    service = 'tcb'
    ts = int(time.time())
    body = {'EnvId': CLOUDBASE_ENV, 'MgoCommands': mgo_commands}
    payload = json.dumps(body, ensure_ascii=False).encode('utf-8')
    headers = {
        'Host': CB_HOST,
        'Content-Type': 'application/json; charset=utf-8',
        'X-TC-Action': 'RunCommands',
        'X-TC-Version': CB_VERSION,
        'X-TC-Region': CB_REGION,
        'X-TC-Timestamp': str(ts),
    }
    headers['Authorization'] = _tc3_sign_std(
        CLOUDBASE_SECRET_ID, CLOUDBASE_SECRET_KEY, 'POST', '/', '', headers, payload, ts, service)
    try:
        r = requests.post('https://%s/' % CB_HOST, headers=headers, data=payload, timeout=20)
        if r.status_code >= 400:
            print('[CloudBase] RunCommands HTTP %s: %s' % (r.status_code, r.text[:200]))
            return False, None
        j = r.json()
        resp = j.get('Response', j)
        if 'Error' in resp:
            print('[CloudBase] RunCommands 错误 %s: %s' % (resp['Error'].get('Code'), resp['Error'].get('Message')))
            return False, None
        return True, (resp.get('Data') or [])
    except Exception as e:
        print('[CloudBase] RunCommands 请求失败: %s' % e)
        return False, None


def _cb_run(command_type, collection, command):
    """单命令便捷封装；command 为 dict（MongoDB 原生命令），内部转 JSON 字符串。"""
    return cb_request([
        {
            'TableName': collection,
            'CommandType': command_type,
            'Command': json.dumps(command, ensure_ascii=False),
        }
    ])


def _ext_json_decode(v):
    """递归解析 CloudBase RunCommands 返回的 MongoDB Extended JSON 类型标注
    （$numberInt/$numberLong/$numberDouble/$date/$oid/$binary 等）为普通 Python 值。"""
    if isinstance(v, dict):
        if len(v) == 1:
            if '$numberInt' in v or '$numberLong' in v:
                try:
                    return int(v.get('$numberInt') or v.get('$numberLong'))
                except Exception:
                    return v
            if '$numberDouble' in v or '$numberDecimal' in v:
                try:
                    return float(v.get('$numberDouble') or v.get('$numberDecimal'))
                except Exception:
                    return v
            if '$date' in v:
                return v['$date']
            if '$oid' in v:
                return v['$oid']
            if '$binary' in v:
                b = v['$binary'] or {}
                return b.get('base64', '')
        return {k: _ext_json_decode(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_ext_json_decode(x) for x in v]
    return v


def cb_find(collection, query, sort=None, limit=20):
    """按等值条件查询文档；返回文档列表（dict，已解码 Extended JSON 类型），失败返回 None。"""
    cmd = {'find': collection, 'filter': query, 'limit': limit}
    if sort:
        cmd['sort'] = sort
    ok, data = _cb_run('QUERY', collection, cmd)
    if not ok or not data:
        return None
    raw = data[0]
    try:
        if isinstance(raw, str):
            raw = json.loads(raw)
        if not isinstance(raw, list):
            raw = [raw]
        out = []
        for item in raw:
            if isinstance(item, str):
                item = json.loads(item)
            if isinstance(item, dict):
                out.append(_ext_json_decode(item))
        return out
    except Exception as e:
        print('[CloudBase] 解析查询结果失败: %s' % e)

        return None


def cb_insert(collection, doc):
    """插入单文档；成功返回 True。"""
    cmd = {'insert': collection, 'documents': [doc]}
    ok, _ = _cb_run('INSERT', collection, cmd)
    return ok


def cb_update_many(collection, query, update):
    """按条件批量更新（multi）；成功返回 True。update 形如 {'$set': {...}}。"""
    cmd = {'update': collection, 'updates': [{'q': query, 'u': update, 'multi': True}]}
    ok, _ = _cb_run('UPDATE', collection, cmd)
    return ok


# ---------- 进程内存 fallback（仅开发 / Demo，不视为持久化） ----------
FAMILY_STORE = {
    'families': {},   # family_code -> {family_code, elder_id, child_ids, created_at, updated_at}
    'members': {},    # family_code -> {member_id: member}   # Phase 1 多长辈
    'updates': {},    # family_code -> [update, ...]
    'messages': {},   # family_code -> [message, ...]        # Phase 2 双向家庭消息
    'relationships': {},  # family_code -> {caregiver_id|elder_id: rel}   # Phase 3 多对多照护关系
}


def _fam_now():
    return _dt.now().strftime('%Y-%m-%dT%H:%M:%S')


# ---------- Phase 3：家庭关系模型（family_id + care_relationships，多对多） ----------
def _fam_family_id(family_code):
    """确定性映射：family_code -> family_id。MVP 不引入 UUID。"""
    return 'fam-' + (family_code or '').strip().upper()


def fam_list_relationships(family_code, caregiver_id=None, elder_id=None):
    """列出家庭内的照护关系，可按 caregiver_id / elder_id 过滤。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return []
    if cb_available():
        q = {'family_code': family_code}
        if caregiver_id:
            q['caregiver_id'] = caregiver_id
        if elder_id:
            q['elder_id'] = elder_id
        docs = cb_find('care_relationships', q, limit=200)
        if docs is not None:
            out = []
            for d in docs:
                d = dict(d)
                d.pop('_id', None)
                out.append(d)
            return out
    rels = (FAMILY_STORE['relationships'].get(family_code) or {})
    out = []
    for r in rels.values():
        if caregiver_id and r.get('caregiver_id') != caregiver_id:
            continue
        if elder_id and r.get('elder_id') != elder_id:
            continue
        out.append(r)
    return out


def fam_upsert_relationship(family_code, caregiver_id, elder_id, relationship_type='other', permissions=None):
    """建立/更新一条 care_relationship（幂等：同一 caregiver×elder 只存一条 active）。
    relationship_type: daughter|son|spouse|grandchild|other。返回 (rel, err)。"""
    family_code = (family_code or '').strip().upper()
    if not family_code or not caregiver_id or not elder_id:
        return None, '参数缺失'
    if not fam_member_exists(family_code, caregiver_id) or not fam_member_exists(family_code, elder_id):
        return None, '成员不存在于该家庭'
    perms = {'view_updates': True, 'view_memories': True, 'send_messages': True, 'view_audio': True}
    if isinstance(permissions, dict):
        for k in perms:
            if k in permissions:
                perms[k] = bool(permissions[k])
    rel = {
        'relationship_id': 'rel-%s-%s-%s' % (family_code, caregiver_id, elder_id),
        'family_id': _fam_family_id(family_code),
        'family_code': family_code,
        'caregiver_id': caregiver_id,
        'elder_id': elder_id,
        'relationship_type': (relationship_type or 'other')[:20],
        'permissions': perms,
        'status': 'active',
        'created_at': _fam_now(),
    }
    if cb_available():
        docs = cb_find('care_relationships', {
            'family_code': family_code, 'caregiver_id': caregiver_id, 'elder_id': elder_id}, limit=5)
        if docs is not None:
            if docs:
                rel['relationship_id'] = docs[0].get('relationship_id') or rel['relationship_id']
                cb_update_many('care_relationships',
                               {'family_code': family_code, 'caregiver_id': caregiver_id, 'elder_id': elder_id},
                               {'$set': {'permissions': perms, 'status': 'active',
                                         'relationship_type': rel['relationship_type']}})
                return rel, None
            if cb_insert('care_relationships', rel):
                return rel, None
            return None, 'CloudBase 写入失败'
    rels = FAMILY_STORE['relationships'].setdefault(family_code, {})
    key = caregiver_id + '|' + elder_id
    if key in rels:
        rels[key].update({'permissions': perms, 'status': 'active',
                          'relationship_type': rel['relationship_type']})
        return rels[key], None
    rels[key] = rel
    return rel, None


def fam_ensure_relationships(family_code):
    """懒迁移：确保家庭中每个 caregiver × 每个 elder 都有一条 active 全权限关系。
    旧家庭（role=child 与 role=elder）首次访问自动补齐，不删旧字段。返回新增的关系列表。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return []
    members, _ = fam_list_members(family_code)
    elders = [m for m in members if m.get('role') == 'elder']
    caregivers = [m for m in members if m.get('role') in ('child', 'caregiver')]
    if not elders or not caregivers:
        return []
    keys = set((r.get('caregiver_id'), r.get('elder_id'))
               for r in fam_list_relationships(family_code))
    created = []
    for c in caregivers:
        for e in elders:
            if (c['member_id'], e['member_id']) in keys:
                continue
            rel, _ = fam_upsert_relationship(family_code, c['member_id'], e['member_id'])
            if rel:
                created.append(rel)
    return created


def fam_can(family_code, caregiver_id, elder_id, perm='view_updates'):
    """caregiver 对 elder 是否拥有某权限（以 care_relationships 为准）。返回 bool。"""
    if not family_code or not caregiver_id or not elder_id:
        return False
    rels = fam_list_relationships(family_code, caregiver_id=caregiver_id, elder_id=elder_id)
    for r in rels:
        if r.get('status') != 'active':
            continue
        p = r.get('permissions') or {}
        if p.get(perm, True):   # 旧数据无 permissions 字段 → 默认放行
            return True
    return False


def fam_my_elders(family_code, caregiver_id):
    """caregiver「我的长辈」：有 active 关系的 elder 成员列表 + 关系明细。返回 (elders, rels)。"""
    rels = fam_list_relationships(family_code, caregiver_id=caregiver_id)
    active = [r for r in rels if r.get('status') == 'active']
    elders = []
    for r in active:
        m = _fam_find_member(family_code, r.get('elder_id'))
        if m:
            m = dict(m)
            m['relationship_type'] = r.get('relationship_type', 'other')
            m['permissions'] = r.get('permissions') or {}
            elders.append(m)
    return elders, active


# ======================================================================
# Phase 5：社区活动（community_activities）数据层
#   原则：AI 只发现/筛选/推荐/解释，不创造活动/时间/地点/报名方式。
#   三轴语义：source_type(admin|official|user) × discovered_by(admin|ai|user) × verification_status(pending|verified|rejected)
# ======================================================================
CMT_VERIFY_STALE_DAYS = 30          # last_verified_at 超过该天数视为「可能已过期」
_CMT_SERVER_FIELDS = ('source_type', 'discovered_by', 'verification_status',
                      'verified_by', 'verified_at', 'status', 'activity_id',
                      'created_at', 'updated_at', 'last_verified_at')


def _cmt_now():
    return _dt.now().strftime('%Y-%m-%dT%H:%M:%S')


def _cmt_activity_id():
    return 'act-%s-%s' % (_dt.now().strftime('%Y%m%dT%H%M%S'), uuid.uuid4().hex[:8])


def _cmt_norm(s):
    return str(s or '').strip()


def _cmt_pick_client(data, allow=None):
    """从客户端请求中挑选可写的业务字段（服务端字段一律忽略，不可被客户端覆盖）。"""
    allow = allow or {
        'title', 'description', 'organization',
        'location', 'start_time', 'end_time', 'registration',
        'source_url', 'source_note', 'family_code', 'elder_id',
    }
    out = {}
    for k in allow:
        if k in data and data[k] is not None:
            v = data[k]
            if isinstance(v, str):
                v = v.strip()
            if v != '':
                out[k] = v
    return out


def cmt_admin_insert(data, admin_key):
    """Admin 录入（source_type=admin，录入即核实）。
    admin_key 必须匹配 COMMUNITY_ADMIN_KEY；服务器生成核实/来源字段，客户端不可覆盖。"""
    if not COMMUNITY_ADMIN_KEY or admin_key != COMMUNITY_ADMIN_KEY:
        return False, 'admin key 无效'
    c = _cmt_pick_client(data)
    # admin 录入是公共社区数据：强制脱离家庭归属，客户端不可携带 family_code/elder_id
    c.pop('family_code', None)
    c.pop('elder_id', None)
    if not c.get('title') or not c.get('start_time') or not ((c.get('location') or {}).get('city')):
        return False, 'title / start_time / location.city 必填'
    # source_type 由服务端生成：仅接受 admin / official（官方公开来源），其余忽略
    source_type = data.get('source_type') if data.get('source_type') in ('admin', 'official') else 'admin'
    doc = {
        'activity_id': _cmt_activity_id(),
        'source_type': source_type,
        'discovered_by': 'admin',
        'verification_status': 'verified',
        'verified_by': 'admin',
        'verified_at': _cmt_now(),
        'status': 'active',
        'last_verified_at': _cmt_now(),
        'created_at': _cmt_now(),
        'updated_at': _cmt_now(),
    }
    doc.update(c)
    if cb_available():
        if cb_insert('community_activities', doc):
            return True, doc['activity_id']
        return False, 'CloudBase 写入失败'
    return False, 'CloudBase 不可用'


def cmt_add_clue(data):
    """AI 从对话中发现的活动线索 → ai/pending/draft，绝不直接作为真实活动展示。"""
    c = _cmt_pick_client(data)
    if not c.get('title'):
        return False, 'title 必填'
    doc = {
        'activity_id': _cmt_activity_id(),
        'source_type': 'user',                 # 原始信息来自老人/家属
        'discovered_by': 'ai',                 # 由 AI 从对话中发现
        'verification_status': 'pending',
        'status': 'draft',
        'ai_note': 'AI 从聊天中发现了一条可能的活动信息，尚未确认。',
        'last_verified_at': _cmt_now(),
        'created_at': _cmt_now(),
        'updated_at': _cmt_now(),
    }
    doc.update(c)
    if cb_available():
        if cb_insert('community_activities', doc):
            return True, doc['activity_id']
        return False, 'CloudBase 写入失败'
    return False, 'CloudBase 不可用'


def _cmt_activity_effective(act, now=None):
    """计算活动「有效态」：返回 (in_active_list, stale)。
    - ended：end_time（或仅 start_time）早于 now → 不进 active 列表
    - stale：last_verified_at 距今超 CMT_VERIFY_STALE_DAYS 天 → 提示可能已过期
    - cancelled / rejected / pending / draft → 不进 active 列表"""
    now = now or _dt.now()
    st = (act.get('status') or '').strip()
    vs = (act.get('verification_status') or '').strip()
    if vs != 'verified' or st != 'active':
        return False, False
    end = act.get('end_time') or act.get('start_time') or ''
    if end:
        try:
            if _dt.fromisoformat(end) < now:
                return False, False       # 已结束
        except ValueError:
            pass
    stale = False
    lv = act.get('last_verified_at') or ''
    if lv:
        try:
            stale = (now - _dt.fromisoformat(lv)).days > CMT_VERIFY_STALE_DAYS
        except ValueError:
            pass
    return True, stale


def _cmt_match_region(act, city, district, street):
    """地区匹配：city 必匹配；district/street 有查询值时需精确匹配，无查询值则放宽。"""
    loc = act.get('location') or {}
    if city and _cmt_norm(loc.get('city')) != _cmt_norm(city):
        return False
    if district and _cmt_norm(loc.get('district')) != _cmt_norm(district):
        return False
    if street and _cmt_norm(loc.get('street')) != _cmt_norm(street):
        return False
    return True


def cmt_find_active(city=None, district=None, street=None, include_stale=False, limit=50):
    """老人端活动列表：仅 verified + active + 未过期 + 地区匹配。失败返回 None。"""
    if not cb_available():
        return None
    rows = cb_find('community_activities', {
        'verification_status': 'verified', 'status': 'active',
    }, sort={'start_time': 1}, limit=200) or []
    out = []
    for r in rows:
        in_list, stale = _cmt_activity_effective(r)
        if not in_list:
            continue
        if not _cmt_match_region(r, city, district, street):
            continue
        if stale and not include_stale:
            continue
        item = dict(r)
        item['stale'] = stale
        out.append(item)
        if len(out) >= limit:
            break
    return out


def cmt_find_pending(family_code, limit=50):
    """子女端待核实列表：该家庭内 discovered_by=ai|user 且 pending 的记录。失败返回 None。"""
    if not cb_available():
        return None
    family_code = _cmt_norm(family_code)
    rows = cb_find('community_activities', {
        'verification_status': 'pending',
    }, sort={'created_at': -1}, limit=200) or []
    out = []
    for r in rows:
        if family_code and _cmt_norm(r.get('family_code')) != family_code:
            continue
        out.append(r)
        if len(out) >= limit:
            break
    return out


def cmt_verify(activity_id, action, member_id, family_code):
    """子女确认/拒绝待核实线索。action: confirm|reject。
    确认 → verified + active（verified_by/verified_at 记录核实人）；拒绝 → rejected（永不展示）。"""
    if action not in ('confirm', 'reject'):
        return False, 'action 必须为 confirm|reject'
    if not cb_available():
        return False, 'CloudBase 不可用'
    rows = cb_find('community_activities', {'activity_id': activity_id}, limit=5)
    act = next((d for d in (rows or []) if d.get('activity_id') == activity_id), None)
    if not act:
        return False, '活动不存在'
    if (act.get('verification_status') or '') != 'pending':
        return False, '仅可核实 pending 状态的线索'
    if family_code and _cmt_norm(act.get('family_code')) != _cmt_norm(family_code):
        return False, '线索不属于该家庭'
    now = _cmt_now()
    if action == 'confirm':
        update = {'$set': {
            'verification_status': 'verified',
            'verified_by': member_id or 'unknown',
            'verified_at': now,
            'status': 'active',
            'last_verified_at': now,
            'updated_at': now,
            'ai_note': '',
            # 确认后即成为公共社区数据：脱离原家庭归属（核实人 verified_by 仍可追溯）
            'family_code': '',
            'elder_id': '',
        }}
    else:
        update = {'$set': {
            'verification_status': 'rejected',
            'status': 'draft',
            'updated_at': now,
        }}
    if cb_update_many('community_activities', {'activity_id': activity_id}, update):
        return True, 'ok'
    return False, '更新失败'


def _fam_next_member_id(family_code, role, existing_ids):
    """成员 ID 生成规则：
    - 每个家庭第一位 elder 的 member_id = family_code（兼容旧数据 elder_id==family_code
      的 family_updates，旧家庭首次绑定即可正确解析历史记录）；
    - 后续 elder 生成 family_code-E2 / -E3 …，child 生成 family_code-C1 / -C2 …"""
    existing_ids = existing_ids or []
    if role == 'elder' and family_code not in existing_ids:
        return family_code
    prefix = 'E' if role == 'elder' else 'C'
    k = 1
    while True:
        mid = '%s-%s%d' % (family_code, prefix, k)
        if mid not in existing_ids:
            return mid
        k += 1


def fam_upsert_family(family_code, role, user_id, name='', avatar='', member_id=''):
    """elder：家庭不存在则创建，存在则返回已有；caregiver：家庭存在则加入（幂等）。
    多长辈（Phase 1）：每次绑定都会确保家庭存在一条 family_members 成员记录。
      - elder 携带 member_id（设备已存）→ 复用/更新该成员；
      - elder 未携带 → 自动分配（第一位 = family_code，后续 -E{n}）；
      - caregiver 的 member_id 即 child_id（user_id）。
    Phase 3：写入 family_id（懒迁移）；新成员 role 统一为 elder|caregiver（旧 child 兼容读取）；
    每次绑定自动补齐「caregiver × 全部 elder」全权限 care_relationships（懒迁移）。
    返回 (ok, family_dict, member_dict|None, err)。CloudBase 失败时回退进程内存。"""
    family_code = (family_code or '').strip().upper()
    if not family_code or len(family_code) != 6:
        return False, None, None, 'family_code 无效（需 6 位）'
    is_caregiver = role in ('child', 'caregiver')
    member_role = 'caregiver' if is_caregiver else 'elder'
    family_id = _fam_family_id(family_code)
    member = None
    if cb_available():
        existing = cb_find('families', {'family_code': family_code}, limit=5)
        if existing is not None:
            fam = next((x for x in existing if x.get('family_code') == family_code), None)
            if fam is None:
                if is_caregiver:
                    return False, None, None, '家庭不存在（请先让老人端绑定该家庭码）'
                doc = {'family_id': family_id, 'family_code': family_code, 'elder_id': family_code,
                       'child_ids': [], 'family_name': name or ('我的家庭'),
                       'created_at': _fam_now(), 'updated_at': _fam_now()}
                if not cb_insert('families', doc):
                    return False, None, None, 'CloudBase 写入失败'
                fam = doc
            elif not fam.get('family_id'):
                # 懒迁移：旧家庭补齐 family_id（不删旧字段）
                if not cb_update_many('families', {'family_code': family_code},
                                      {'$set': {'family_id': family_id, 'updated_at': _fam_now()}}):
                    return False, None, None, 'CloudBase 更新失败'
                fam = dict(fam)
                fam['family_id'] = family_id
            if is_caregiver:
                child_ids = fam.get('child_ids') or []
                if user_id and user_id not in child_ids:
                    child_ids = list(child_ids) + [user_id]
                    if not cb_update_many('families', {'family_code': family_code},
                                          {'$set': {'child_ids': child_ids, 'updated_at': _fam_now()}}):
                        return False, None, None, 'CloudBase 更新失败'
                    fam = dict(fam)
                    fam['child_ids'] = child_ids
            # ---- family_members 成员记录 ----
            member, merr = fam_upsert_member(family_code, member_role, user_id, name, avatar, member_id)
            if member is None:
                return False, None, None, merr or '成员写入失败'
            fam_ensure_relationships(family_code)   # 懒迁移：自动补齐全权限照护关系
            return True, fam, member, None
        # CloudBase 查询失败 → 落到进程内存，不阻断
    fam = FAMILY_STORE['families'].get(family_code)
    if fam is None:
        if is_caregiver:
            return False, None, None, '家庭不存在（请先让老人端绑定该家庭码）'
        fam = {'family_id': family_id, 'family_code': family_code, 'elder_id': family_code,
               'child_ids': [], 'family_name': name or ('我的家庭'),
               'created_at': _fam_now(), 'updated_at': _fam_now()}
        FAMILY_STORE['families'][family_code] = fam
    elif not fam.get('family_id'):
        fam['family_id'] = family_id
        fam['updated_at'] = _fam_now()
    if is_caregiver and user_id and user_id not in (fam.get('child_ids') or []):
        fam['child_ids'] = (fam.get('child_ids') or []) + [user_id]
        fam['updated_at'] = _fam_now()
    member, merr = fam_upsert_member(family_code, member_role, user_id, name, avatar, member_id)
    if member is None:
        return False, None, None, merr or '成员写入失败'
    fam_ensure_relationships(family_code)   # 懒迁移：自动补齐全权限照护关系
    return True, fam, member, None


def fam_upsert_member(family_code, role, user_id, name='', avatar='', member_id=''):
    """确保 family_members 中存在该角色的成员记录并返回 (member, err)。
    成员 ID 规则：elder 携带 member_id → 复用/补建；未携带 → 自动分配（第一位=family_code）；
    caregiver 恒用 child_id（user_id）作为 member_id，重复绑定幂等更新 name。
    Phase 3：新写入 role 统一为 elder|caregiver（child 兼容读取），写入 family_id。
    CloudBase 与进程内存双写；CloudBase 查询失败时回退内存。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return None, 'family_code 必填'
    is_caregiver = role in ('child', 'caregiver')
    role = 'caregiver' if is_caregiver else 'elder'
    name = (name or '').strip()
    # 已存在的成员 ID 集合
    existing_ids = None
    if cb_available():
        docs = cb_find('family_members', {'family_code': family_code}, limit=100)
        if docs is not None:
            existing_ids = [x.get('member_id') for x in docs if x.get('member_id')]
    if existing_ids is None:
        existing_ids = list((FAMILY_STORE['members'].get(family_code) or {}).keys())

    mid = ((member_id or '').strip() or (user_id if is_caregiver else '')
           or _fam_next_member_id(family_code, role, existing_ids))
    found = _fam_find_member(family_code, mid)
    if found:
        patch = {}
        if name:
            patch['name'] = name
        if avatar:
            patch['avatar'] = avatar
        if not found.get('family_id'):
            patch['family_id'] = _fam_family_id(family_code)
        if patch:
            found = dict(found)
            found.update(patch)
            found['updated_at'] = _fam_now()
            _fam_save_member(family_code, found, is_update=True)
        return found, None

    member = {
        'member_id': mid,
        'family_id': _fam_family_id(family_code),
        'family_code': family_code,
        'role': role,
        'name': name or ('长辈' if role == 'elder' else '家人'),
        'avatar': avatar or '',
        'status': 'active',
        'created_at': _fam_now(),
        'updated_at': _fam_now(),
    }
    _fam_save_member(family_code, member, is_update=False)
    return member, None


def _fam_find_member(family_code, member_id):
    if not member_id:
        return None
    if cb_available():
        docs = cb_find('family_members', {'family_code': family_code, 'member_id': member_id}, limit=5)
        if docs is not None:
            for d in docs:
                if d.get('member_id') == member_id:
                    d = dict(d)
                    d.pop('_id', None)
                    return d
    return FAMILY_STORE['members'].get(family_code, {}).get(member_id)


def _fam_save_member(family_code, member, is_update=False):
    """写成员记录：is_update=True 用 update_many（幂等更新已有），否则 insert。
    CloudBase 失败时静默落内存（不阻断）。"""
    family_code = (family_code or '').strip().upper()
    member = dict(member)
    member.pop('_id', None)
    mid = member.get('member_id')
    if cb_available():
        if is_update:
            if cb_update_many('family_members', {'family_code': family_code, 'member_id': mid},
                              {'$set': member}):
                return
        elif cb_insert('family_members', member):
            return
    FAMILY_STORE['members'].setdefault(family_code, {})[mid] = member


def fam_list_members(family_code, role=None):
    """列出家庭成员；返回 (members, storage)。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return [], 'local'
    if cb_available():
        docs = cb_find('family_members', {'family_code': family_code}, limit=100)
        if docs is not None:
            out = []
            for d in docs:
                d = dict(d)
                d.pop('_id', None)
                if role and d.get('role') != role:
                    continue
                out.append(d)
            return out, 'cloudbase'
    items = list((FAMILY_STORE['members'].get(family_code) or {}).values())
    if role:
        items = [m for m in items if m.get('role') == role]
    return items, 'local'


def fam_add_update(family_code, elder_id, payload):
    """写一条 family_updates（B 类家庭关注）；elder_id 为长辈 member_id。
    返回 'cloudbase' / 'local' / None。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return None
    doc = {
        'family_code': family_code,
        'elder_id': elder_id or family_code,
        'type': payload.get('type', 'family_attention'),
        'category': payload.get('category', 'B'),
        'message': payload.get('message', ''),
        'original_expression': payload.get('original_expression', ''),
        'created_at': _fam_now(),
        'read_by_children': [],
    }
    if cb_available() and cb_insert('family_updates', doc):
        return 'cloudbase'
    items = FAMILY_STORE['updates'].setdefault(family_code, [])
    items.insert(0, doc)
    FAMILY_STORE['updates'][family_code] = items[:50]
    return 'local'


def fam_get_updates(family_code, limit=20, elder_id=None):
    """按 family_code（可再按 elder_id）取最近 N 条（倒序）；返回 (updates, storage)。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return [], 'local'
    query = {'family_code': family_code}
    if elder_id:
        query['elder_id'] = elder_id
    if cb_available():
        docs = cb_find('family_updates', query, sort={'created_at': -1}, limit=limit)
        if docs is not None:
            out = []
            for d in docs:
                d = dict(d)
                d.pop('_id', None)
                out.append(d)
            return out, 'cloudbase'
    items = (FAMILY_STORE['updates'].get(family_code) or [])[:limit]
    if elder_id:
        items = [u for u in items if u.get('elder_id') == elder_id]
    return items, 'local'


# ---------- Phase 2：双向家庭消息（family_messages） ----------
def fam_member_exists(family_code, member_id):
    """member_id 是否属于该 family_code 的 family_members（严谨校验，防跨家庭读写）。"""
    if not member_id:
        return False
    return _fam_find_member(family_code, member_id) is not None


def fam_add_message(family_code, sender_id, sender_role, receiver_id, content, sender_name=''):
    """写一条 family_messages；sender/receiver 必须属于该家庭。返回 (doc, storage) 或 (None, err)。"""
    family_code = (family_code or '').strip().upper()
    content = (content or '').strip()
    if not family_code:
        return None, 'family_code 必填'
    if not content:
        return None, '消息内容不能为空'
    if not fam_member_exists(family_code, sender_id):
        return None, 'sender_id 不存在于该家庭'
    if not fam_member_exists(family_code, receiver_id):
        return None, 'receiver_id 不存在于该家庭'
    doc = {
        'message_id': _fam_now() + '-' + str(abs(hash(sender_id + receiver_id + content)) % 100000),
        'family_code': family_code,
        'sender_id': sender_id,
        'sender_role': sender_role or 'child',
        'sender_name': (sender_name or '')[:40],   # 发送者自己填写的称呼，落款用（非 AI 昵称）
        'receiver_id': receiver_id,
        'content': content[:500],
        'created_at': _fam_now(),
        'read_at': None,
    }
    if cb_available() and cb_insert('family_messages', doc):
        return doc, 'cloudbase'
    items = FAMILY_STORE['messages'].setdefault(family_code, [])
    items.insert(0, doc)
    FAMILY_STORE['messages'][family_code] = items[:200]
    return doc, 'local'


def fam_get_messages(family_code, member_id=None, other_id=None, limit=50):
    """取某成员收发的所有消息（sender/receiver 命中 member_id），可按对方 other_id 过滤；倒序。
    两端复用：子女端用 member_id=child 拉自己发的；老人端用 member_id=elder 拉收到的。
    强制 family_code，杜绝跨家庭读取。返回 (messages, storage)。"""
    family_code = (family_code or '').strip().upper()
    if not family_code:
        return [], 'local'
    query = {'family_code': family_code}
    if member_id:
        # MongoDB $or 不支持直接放在顶层，这里用应用层过滤更稳妥（数据量小）
        pass
    if cb_available():
        docs = cb_find('family_messages', query, sort={'created_at': -1}, limit=limit * 2)
        if docs is not None:
            out = []
            for d in docs:
                d = dict(d)
                d.pop('_id', None)
                if member_id and not (d.get('sender_id') == member_id or d.get('receiver_id') == member_id):
                    continue
                if other_id and not (d.get('sender_id') == other_id or d.get('receiver_id') == other_id):
                    continue
                out.append(d)
                if len(out) >= limit:
                    break
            return out, 'cloudbase'
    items = list((FAMILY_STORE['messages'].get(family_code) or []))
    items.sort(key=lambda x: x.get('created_at', ''), reverse=True)
    out = []
    for d in items:
        if member_id and not (d.get('sender_id') == member_id or d.get('receiver_id') == member_id):
            continue
        if other_id and not (d.get('sender_id') == other_id or d.get('receiver_id') == other_id):
            continue
        out.append(d)
        if len(out) >= limit:
            break
    return out, 'local'


def fam_mark_read(family_code, member_id, message_ids=None):
    """把发给 member_id 且未读的（或指定 message_ids 中属于该接收方的）标记为已读。返回影响条数。"""
    family_code = (family_code or '').strip().upper()
    if not family_code or not member_id:
        return 0
    ts = _fam_now()
    count = 0

    def _apply(doc):
        nonlocal count
        if doc.get('receiver_id') != member_id or doc.get('read_at'):
            return
        if message_ids and doc.get('message_id') not in message_ids:
            return
        doc['read_at'] = ts
        count += 1

    if cb_available():
        docs = cb_find('family_messages', {'family_code': family_code, 'receiver_id': member_id}, limit=200)
        if docs is not None:
            to_update = []
            for d in docs:
                if d.get('read_at'):
                    continue
                if message_ids and d.get('message_id') not in message_ids:
                    continue
                to_update.append(d.get('message_id'))
            for mid in to_update:
                cb_update_many('family_messages',
                               {'family_code': family_code, 'message_id': mid},
                               {'$set': {'read_at': ts}})
            return len(to_update)
    for d in (FAMILY_STORE['messages'].get(family_code) or []):
        _apply(d)
    return count


def family_persist_hook(req_data, d):
    """/api/family B 类 → 写 family_updates；任何失败只记日志，不影响原响应。"""
    try:
        if not d or d.get('category') != 'B' or not d.get('family_notice'):
            return
        family_code = str(req_data.get('family_code') or req_data.get('elder_id') or '').strip().upper()
        if not family_code:
            print('[家庭共享] B 类命中但请求未携带 family_code，跳过持久化')
            return
        elder_id = str(req_data.get('elder_id') or family_code).strip() or family_code
        storage = fam_add_update(family_code, elder_id, {
            'type': 'family_attention',
            'category': 'B',
            'message': d.get('family_message') or d.get('elder_reply') or '',
            'original_expression': d.get('original_expression') or '',
        })
        print('[家庭共享] B 类家庭关注已持久化(%s): family_code=%s' % (storage, family_code))
    except Exception as e:
        print('[家庭共享] 持久化钩子异常(不影响回复): %s' % e)


# ======================================================================
# PoC（开发专用，不公开 HTTP API）：
#   用标准腾讯云 API（tcb.tencentcloudapi.com / RunCommands / TC3 签名）
#   执行只读查询 families limit=1，验证「不经环境成员管理员」的最小权限路径。
#   用法：python3.11 server.py --poc-runcommands
#   注意：RunCommands 的 CAM 授权为操作级（resource="*"），不支持按 EnvId 资源级限制。
#   约束：不写库、不打印密钥（SecretId 仅脱敏显示）。
# ======================================================================
def _tc3_sign_std(secret_id, secret_key, method, uri, query_string, headers, payload, timestamp, service):
    """标准腾讯云 TC3-HMAC-SHA256 签名（与 CloudBase OpenAPI 的固定串签名不同）。"""
    date = _dt.utcfromtimestamp(timestamp).strftime('%Y-%m-%d')
    algorithm = 'TC3-HMAC-SHA256'
    canonical_headers = 'content-type:application/json; charset=utf-8\nhost:%s\n' % headers['Host']
    signed_headers = 'content-type;host'
    hashed_payload = hashlib.sha256(payload).hexdigest()
    canonical_request = '%s\n%s\n%s\n%s\n%s\n%s' % (
        method, uri, query_string, canonical_headers, signed_headers, hashed_payload)
    credential_scope = '%s/%s/tc3_request' % (date, service)
    string_to_sign = '%s\n%d\n%s\n%s' % (
        algorithm, timestamp, credential_scope,
        hashlib.sha256(canonical_request.encode('utf-8')).hexdigest())

    def _hmac(key, msg):
        return hmac.new(key, msg.encode('utf-8'), hashlib.sha256).digest()

    secret_date = _hmac(('TC3' + secret_key).encode('utf-8'), date)
    secret_service = _hmac(secret_date, service)
    secret_signing = _hmac(secret_service, 'tc3_request')
    signature = hmac.new(secret_signing, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()
    return '%s Credential=%s/%s, SignedHeaders=%s, Signature=%s' % (
        algorithm, secret_id, credential_scope, signed_headers, signature)


def tcb_poc_runcommands():
    """PoC：RunCommands 只读查询 families limit=1。返回 True/False。"""
    print('=' * 62)
    print('PoC · tcb.tencentcloudapi.com RunCommands（只读查询 families limit=1）')
    print('=' * 62)
    if not (CLOUDBASE_SECRET_ID and CLOUDBASE_SECRET_KEY and CLOUDBASE_ENV):
        print('[FAIL] config.env 缺少 CLOUDBASE_SECRET_ID / SECRET_KEY / ENV，无法执行')
        return False
    region = os.environ.get('CLOUDBASE_REGION', 'ap-shanghai')
    service = 'tcb'
    host = 'tcb.tencentcloudapi.com'
    ts = int(time.time())
    command = json.dumps({'find': 'families', 'limit': 1}, ensure_ascii=False)
    # 官方 RunCommands 文档（2026-07-28）：
    #   EnvId 为顶层请求参数，不属于 MgoCommands.N；
    #   MgoCommands.N 仅含 TableName / CommandType / Command。
    body = {
        'EnvId': CLOUDBASE_ENV,
        'MgoCommands': [
            {
                'TableName': 'families',
                'CommandType': 'QUERY',
                'Command': command,
            }
        ],
    }
    payload = json.dumps(body, ensure_ascii=False).encode('utf-8')
    headers = {
        'Host': host,
        'Content-Type': 'application/json; charset=utf-8',
        'X-TC-Action': 'RunCommands',
        'X-TC-Version': '2018-06-08',
        'X-TC-Region': region,
        'X-TC-Timestamp': str(ts),
    }
    headers['Authorization'] = _tc3_sign_std(
        CLOUDBASE_SECRET_ID, CLOUDBASE_SECRET_KEY, 'POST', '/', '',
        headers, payload, ts, service)
    print('Region   :', region)
    print('EnvId    :', CLOUDBASE_ENV)
    print('SecretId :', CLOUDBASE_SECRET_ID[:6] + '****' + CLOUDBASE_SECRET_ID[-4:])  # 脱敏
    print('TableName:', 'families')
    print('CommandType:', 'QUERY')
    print('Command  :', command)
    print('请求体（EnvId 顶层 + MgoCommands.N=TableName/CommandType/Command，仅 find/limit，无写操作）')
    print('-- 请求中 --')
    try:
        r = requests.post('https://%s/' % host, headers=headers, data=payload, timeout=20)
        print('HTTP status:', r.status_code)
        try:
            j = r.json()
        except Exception:
            print('响应非 JSON（前 300 字符）:', r.text[:300])
            return False
        resp = j.get('Response', j)
        if 'Error' in resp:
            err = resp['Error']
            print('腾讯云错误码:', err.get('Code'), '-', err.get('Message'))
            print('[FAIL] PoC 未通过（上为权限/参数类错误，未写库）')
            return False
        data = resp.get('Data') or []
        print('返回 Data 条数:', len(data))
        for i, item in enumerate(data[:2]):
            s = item if isinstance(item, str) else json.dumps(item, ensure_ascii=False)
            print('Data[%d]（脱敏截断 400 字）: %s' % (i, s[:400]))
        print('[OK] PoC 通过：RunCommands 只读查询成功（未写库，环境成员权限保持不变）')
        return True
    except Exception as e:
        print('网络/请求异常:', e)
        print('[FAIL] PoC 未完成（凭据/网络问题，未写库）')
        return False


def tcb_test_crud():
    """开发专用 CRUD 测试：在 families / family_updates 写入带 _test 标记的测试数据，
    依次验证 insert / find / update_many，结束后用 DELETE 清理，不影响真实数据与 AI 聊天。
    用法：python3.11 server.py --test-crud（不公开 HTTP API）。"""
    print('=' * 62)
    print('CRUD 测试 · RunCommands insert / find / update_many + 清理')
    print('=' * 62)
    if not cb_available():
        print('[FAIL] config.env 缺少 CLOUDBASE_SECRET_ID / SECRET_KEY / ENV，无法执行')
        return False
    code = 'TSTCR1'
    now = _fam_now()
    fam_doc = {'family_code': code, 'elder_id': code, 'child_ids': [],
               'created_at': now, 'updated_at': now, '_test': True}
    upd_doc = {'family_code': code, 'elder_id': code, 'type': 'family_attention',
               'category': 'B', 'message': 'CRUD 测试', 'original_expression': '',
               'created_at': now, 'read_by_children': [], '_test': True}

    # 1) insert families
    ok_fam = cb_insert('families', fam_doc)
    print('[1] insert families        :', 'OK' if ok_fam else 'FAIL')
    # 2) insert family_updates
    ok_upd = cb_insert('family_updates', upd_doc)
    print('[2] insert family_updates  :', 'OK' if ok_upd else 'FAIL')
    # 3) find families
    found = cb_find('families', {'family_code': code}, limit=5)
    ok_find = isinstance(found, list) and any(x.get('family_code') == code for x in found)
    print('[3] find families          :', 'OK' if ok_find else 'FAIL', '->', found)
    # 4) update_many families
    ok_upd2 = cb_update_many('families', {'family_code': code},
                             {'$set': {'child_ids': ['child_x'], 'updated_at': _fam_now()}})
    print('[4] update_many families   :', 'OK' if ok_upd2 else 'FAIL')
    # 5) 重新 find 验证更新生效
    found2 = cb_find('families', {'family_code': code}, limit=5)
    ok_verify = isinstance(found2, list) and any('child_x' in (x.get('child_ids') or []) for x in found2)
    print('[5] verify update applied  :', 'OK' if ok_verify else 'FAIL', '->', found2)
    # 6) 清理：DELETE 测试数据 + 进程内存兜底
    d1 = _cb_run('DELETE', 'families', {'delete': 'families', 'deletes': [{'q': {'family_code': code}, 'limit': 0}]})
    d2 = _cb_run('DELETE', 'family_updates',
                 {'delete': 'family_updates', 'deletes': [{'q': {'family_code': code}, 'limit': 0}]})
    FAMILY_STORE['families'].pop(code, None)
    FAMILY_STORE['updates'].pop(code, None)
    print('[6] cleanup (delete)       :', 'OK' if d1[0] and d2[0] else 'FAIL')
    all_ok = ok_fam and ok_upd and ok_find and ok_upd2 and ok_verify
    print('[RESULT]', '全部通过 ✅' if all_ok else '存在失败 ❌')
    return all_ok


# ======================================================================
# 工具：解析 multipart 取 audio 字段
# ======================================================================
def parse_multipart_audio(raw, ctype):
    m = re.search(r'boundary=([^;]+)', ctype or '')
    if not m:
        return None
    boundary = ('--' + m.group(1).strip().strip('"')).encode()
    for part in raw.split(boundary):
        if b'name="audio"' in part and b'filename=' in part:
            idx = part.find(b'\r\n\r\n')
            if idx == -1:
                idx = part.find(b'\n\n')
            if idx == -1:
                continue
            data = part[idx + 4:]
            if data.endswith(b'\r\n'):
                data = data[:-2]
            elif data.endswith(b'\n'):
                data = data[:-1]
            return data
    return None




# ---------- ASR（百炼 qwen3-asr-flash-realtime，WebSocket JSON 协议）----------
def _extract_pcm(wav_bytes):
    """从 WAV 容器中提取裸 PCM 数据；若本身已是裸 PCM 则原样返回。"""
    if wav_bytes[:4] == b'RIFF':
        i = 12
        while i + 8 <= len(wav_bytes):
            cid = wav_bytes[i:i + 4]
            csz = struct.unpack('<I', wav_bytes[i + 4:i + 8])[0]
            if cid == b'data':
                return wav_bytes[i + 8:i + 8 + csz]
            i += 8 + csz + (csz & 1)
        return wav_bytes
    return wav_bytes




def dashscope_asr(audio_bytes, language=''):
    """阿里云百炼 qwen3-asr-flash-realtime 实时语音识别（WebSocket JSON 协议）。
    返回 (text, emotion)：text 为识别文本，emotion 为情感标签（neutral/positive/negative 等，
    模型不支持时为 ''）。language 传 'zh'/'yue-CN' 等；空 = 自动识别（含上海/四川/粤语等方言）。
    """
    if websocket is None:
        raise RuntimeError('缺少 websocket-client 依赖，无法调用 DashScope ASR')
    url = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime'
    ws = websocket.create_connection(
        url,
        header=[
            'Authorization: Bearer ' + DASHSCOPE_API_KEY,
            'OpenAI-Beta: realtime=v1',
        ],
        timeout=30,
    )
    try:
        # 1) session.update：开启 server_vad + 文本转写（语言留空 = 自动识别方言）
        session = {
            'event_id': 'ylzy_session_init',
            'type': 'session.update',
            'session': {
                'modalities': ['text'],
                'input_audio_format': 'pcm',
                'sample_rate': 16000,
                'input_audio_transcription': {},
                'turn_detection': {
                    'type': 'server_vad',
                    'threshold': 0.2,
                    'silence_duration_ms': 800,
                },
            },
        }
        if language:
            session['session']['input_audio_transcription']['language'] = language
        ws.send(json.dumps(session))
        time.sleep(0.5)
        # 2) 音频分片发送：100ms/包（3200B @16k/16bit），间隔 100ms 模拟实时流
        pcm = _extract_pcm(audio_bytes)
        for i in range(0, len(pcm), 3200):
            chunk = pcm[i:i + 3200]
            evt = {
                'event_id': 'ylzy_audio_%d' % i,
                'type': 'input_audio_buffer.append',
                'audio': base64.b64encode(chunk).decode('utf-8'),
            }
            ws.send(json.dumps(evt))
            time.sleep(0.1)
        ws.send(json.dumps({'event_id': 'ylzy_audio_end', 'type': 'input_audio_buffer.commit'}))
        # 3) 接收识别结果：最终结果在 input_audio_transcription.completed 的 transcript 字段，
        #    增量在 input_audio_transcription.text 的 stash 字段（含 emotion）
        text, emotion, last_stash = '', '', ''
        ws.settimeout(25)
        deadline = time.time() + 25
        while time.time() < deadline:
            try:
                raw = ws.recv()
            except Exception:
                break
            try:
                data = json.loads(raw)
            except Exception:
                continue
            t = data.get('type', '')
            if t == 'conversation.item.input_audio_transcription.completed':
                if data.get('transcript'):
                    text = data['transcript']
                emotion = data.get('emotion', emotion)
                break
            elif t == 'conversation.item.input_audio_transcription.text':
                if data.get('stash'):
                    last_stash = data['stash']
                if data.get('emotion'):
                    emotion = data['emotion']
            elif t == 'error':
                raise RuntimeError('DashScope ASR 错误: ' + str(data.get('error', data)))
        if not text:
            text = last_stash
        return text, emotion
    finally:
        try:
            ws.close()
        except Exception:
            pass


def _fix_wav_header(wav_bytes):
    """修复 CosyVoice 返回 WAV 的 data chunk 长度字段（服务端填了错误的超长值，
    导致浏览器按声明长度读取时出错）。修正为实际数据长度。"""
    if not wav_bytes or wav_bytes[:4] != b'RIFF':
        return wav_bytes
    try:
        out = bytearray(wav_bytes)
        i = 12
        while i + 8 <= len(out):
            cid = bytes(out[i:i + 4])
            csz = struct.unpack('<I', out[i + 4:i + 8])[0]
            if cid == b'data':
                actual = len(out) - (i + 8)
                if csz != actual:
                    struct.pack_into('<I', out, i + 4, actual)
                    # 修正 RIFF 大小（chunk 数据 + 44 头 - 8）
                    struct.pack_into('<I', out, 4, len(out) - 8)
                break
            i += 8 + csz + (csz & 1)
        return bytes(out)
    except Exception:
        return wav_bytes


def dashscope_tts(text, format='wav'):
    """百炼 CosyVoice 语音合成（非实时 HTTP），返回音频二进制。
    前端朗读优先走此接口：任何设备/浏览器都能播，不依赖系统语音引擎。
    """
    if not DASHSCOPE_API_KEY:
        raise RuntimeError('DASHSCOPE_API_KEY 未配置，无法调用 CosyVoice')
    body = {
        'model': TTS_MODEL,
        'input': {
            'text': text,
            'voice': TTS_VOICE,
            'format': format,
            'sample_rate': 24000,
        },
    }
    r = requests.post(DASHSCOPE_TTS_URL, headers={
        'Authorization': 'Bearer ' + DASHSCOPE_API_KEY,
        'Content-Type': 'application/json',
    }, json=body, timeout=60)
    if r.status_code != 200:
        raise RuntimeError('CosyVoice 失败: HTTP %s %s' % (r.status_code, r.text[:300]))
    try:
        j = r.json()
    except ValueError:
        raise RuntimeError('CosyVoice 返回非法 JSON')
    # 非流式输出：返回 output.audio.url（24h 有效），需再下载音频
    url = None
    try:
        url = j['output']['audio']['url']
    except (KeyError, TypeError):
        pass
    if not url:
        raise RuntimeError('CosyVoice 错误: ' + str(j)[:300])
    r2 = requests.get(url, timeout=60)
    if r2.status_code != 200:
        raise RuntimeError('CosyVoice 音频下载失败: HTTP %s' % r2.status_code)
    return _fix_wav_header(r2.content)


# ---------- Phase 4：方言映射 + 音频保存 + mock 调试 ----------
ASR_LANG_MAP = {
    'mandarin': 'zh',       # 普通话
    'cantonese': 'yue',     # 粤语（百炼 qwen3-asr language 码）
    # 四川/上海/闽南/客家/其他：百炼 qwen3-asr 在 language 为空时自动识别这些方言 → 留空
    'sichuan': '',
    'shanghai': '',
    'minnan': '',
    'hakka': '',
    'other': '',
}
ASR_LANG_LABELS = {
    'mandarin': '普通话', 'cantonese': '粤语', 'sichuan': '四川话', 'shanghai': '上海话',
    'minnan': '闽南语', 'hakka': '客家话', 'other': '其他',
}

MOCK_ASR_TEXT = {
    'zh': '今天天气不错，我想去公园走走。',
    'yue': '今日天气唔错，我想去公园行下，饮啖茶。',
    'sichuan': '今天天气安逸得很，我想去公园转一圈。',
    'shanghai': '今朝天气蛮好，我想去公园兜兜。',
    'minnan': '今仔日天气真好，我想去公园行行。',
    'hakka': '今日天气唔错，我想去公园遰遰。',
    'other': '今天天气不错，我想出去走走。',
    'mixed': '今天天气不错，我去饮咗杯茶，同老朋友倾下偈。',
}


def _mock_asr(language):
    """mock 模式：按方言返回一段模拟识别文字；'mock-fail' 返回空（模拟识别失败）。"""
    if ASR_ENGINE == 'mock-fail':
        return ''
    key = ASR_LANG_MAP.get(language or '') or (language or '')   # preference → 百炼码；无映射用原键
    return MOCK_ASR_TEXT.get(key) or MOCK_ASR_TEXT.get(language or '') or MOCK_ASR_TEXT['zh']


# ---------- Phase 4B：COS 对象存储（上传 + 预签名 URL，最小权限） ----------
def _cos_tc3_sign(secret_id, secret_key, method, uri, query, headers, payload, timestamp, region):
    """COS REST API 的 TC3-HMAC-SHA256 签名（Authorization 头）。
    与云 API 的差异：credential scope 必须带 region（date/{region}/cos/tc3_request）。"""
    date = time.strftime('%Y-%m-%d', time.gmtime(timestamp))
    algorithm = 'TC3-HMAC-SHA256'
    canonical_headers = 'content-type:%s\nhost:%s\n' % (headers['Content-Type'], headers['Host'])
    signed_headers = 'content-type;host'
    hashed_payload = hashlib.sha256(payload).hexdigest()
    canonical_request = '%s\n%s\n%s\n%s\n%s\n%s' % (
        method, uri, query, canonical_headers, signed_headers, hashed_payload)
    credential_scope = '%s/%s/%s/tc3_request' % (date, region, 'cos')
    string_to_sign = '%s\n%d\n%s\n%s' % (
        algorithm, timestamp, credential_scope,
        hashlib.sha256(canonical_request.encode('utf-8')).hexdigest())

    def _hmac(key, msg):
        return hmac.new(key, msg.encode('utf-8'), hashlib.sha256).digest()

    secret_date = _hmac(('TC3' + secret_key).encode('utf-8'), date)
    secret_service = _hmac(secret_date, 'cos')
    secret_signing = _hmac(secret_service, 'tc3_request')
    signature = hmac.new(secret_signing, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()
    return '%s Credential=%s/%s, SignedHeaders=%s, Signature=%s' % (
        algorithm, secret_id, credential_scope, signed_headers, signature)


def _cos_url_quote(s):
    """COS 的 UrlEncode：RFC3986 unreserved（A-Za-z0-9-_.~）不编码，其余全编码（含 /）。"""
    return urllib.parse.quote(s, safe='')


def _cos_sign_url(secret_id, secret_key, bucket, region, object_key, expires=600):
    """生成 COS 对象「预签名 GET URL」（签名放 query，浏览器可直接播放，无需自定义请求头）。
    q-sign-algorithm=sha1 格式（COS 签名 v5 URL 形式）。"""
    host = '%s.cos.%s.myqcloud.com' % (bucket, region)
    path = '/' + urllib.parse.quote(object_key, safe='/')   # UriPathname：保留 /（与 Authorization 头签名一致）
    start = int(time.time())
    end = start + expires
    q_key_time = '%d;%d' % (start, end)
    params = [
        ('q-sign-algorithm', 'sha1'),
        ('q-ak', secret_id),
        ('q-sign-time', q_key_time),
        ('q-key-time', q_key_time),
        ('q-header-list', 'host'),
        ('q-url-param-list', ''),
    ]
    params.sort(key=lambda kv: kv[0])
    query_str = '&'.join('%s=%s' % (k, _cos_url_quote(v)) for k, v in params)
    # HttpParameters 为空：预签名 URL 的 q-* 签名参数本身不参与签名（COS 服务端从 query 提取校验）
    http_string = 'get\n%s\n\nhost=%s\n' % (path, host)
    sha1_http = hashlib.sha1(http_string.encode('utf-8')).hexdigest()
    string_to_sign = 'sha1\n%s\n%s\n' % (q_key_time, sha1_http)
    # 官方要求：SignKey 取 16 进制字符串形式（非原始二进制）作为 signature 的 HMAC key
    sign_key = hmac.new(secret_key.encode('utf-8'), q_key_time.encode('utf-8'), hashlib.sha1).hexdigest()
    signature = hmac.new(sign_key.encode('utf-8'), string_to_sign.encode('utf-8'), hashlib.sha1).hexdigest()
    url = 'https://%s%s' % (host, path)
    return url + '?' + query_str + '&q-signature=' + signature


def _cos_auth_header(method, object_key, signed_headers, secret_id, secret_key, start, end):
    """COS v5 请求签名（Authorization 头，q-sign-algorithm=sha1）。
    与 query 签名同算法，仅载体不同：header 值整体编码、key 小写按字母序。
    注意：COS 对象存储不识别腾讯云 API 的 TC3-HMAC-SHA256，必须用本格式。"""
    path = '/' + urllib.parse.quote(object_key, safe='/')   # UriPathname：保留 /（预签名 URL 才整体编码）
    headers_str = '&'.join('%s=%s' % (k, _cos_url_quote(v))
                           for k, v in sorted(signed_headers.items()))
    header_list = ','.join(sorted(signed_headers.keys()))
    q_key_time = '%d;%d' % (start, end)
    http_string = '%s\n%s\n\n%s\n' % (method.lower(), path, headers_str)
    string_to_sign = 'sha1\n%s\n%s\n' % (q_key_time, hashlib.sha1(http_string.encode('utf-8')).hexdigest())
    # 官方要求：SignKey 取 16 进制字符串形式（非原始二进制）作为 signature 的 HMAC key
    sign_key = hmac.new(secret_key.encode('utf-8'), q_key_time.encode('utf-8'), hashlib.sha1).hexdigest()
    signature = hmac.new(sign_key.encode('utf-8'), string_to_sign.encode('utf-8'), hashlib.sha1).hexdigest()
    parts = [
        ('q-sign-algorithm', 'sha1'),
        ('q-ak', secret_id),
        ('q-sign-time', q_key_time),
        ('q-key-time', q_key_time),
        ('q-header-list', header_list),
        ('q-url-param-list', ''),
        ('q-signature', signature),
    ]
    # Authorization 头：参数值用原文（分号/冒号不编码），与 query 签名形式不同
    return '&'.join('%s=%s' % (k, v) for k, v in parts)


def cos_put_object(object_key, data, content_type='audio/wav'):
    """上传对象到 COS（私有桶，不设 ACL 继承 bucket 私有）。返回 (ok, err)。"""
    if COS_ENGINE == 'mock':
        return True, None
    if COS_ENGINE == 'mock-fail':
        return False, 'mock-fail'
    if not (COS_SECRET_ID and COS_SECRET_KEY and COS_BUCKET):
        return False, 'COS 未配置'
    host = '%s.cos.%s.myqcloud.com' % (COS_BUCKET, COS_REGION)
    uri = '/' + object_key                                # 实际请求路径（/ 不编码）
    content_type = content_type or 'application/octet-stream'
    start, end = int(time.time()), int(time.time()) + 3600
    # 只签 host（实测：content-type 参与签名会 SignatureDoesNotMatch，COS 对未签名字段不校验）
    signed_headers = {'host': host}
    headers = {'Host': host, 'Content-Type': content_type}
    headers['Authorization'] = _cos_auth_header(
        'put', object_key, signed_headers, COS_SECRET_ID, COS_SECRET_KEY, start, end)
    try:
        r = requests.put('https://' + host + uri, headers=headers, data=data, timeout=60)
        if r.status_code in (200, 204):
            return True, None
        return False, 'COS PUT HTTP %s: %s' % (r.status_code, r.text[:200])
    except Exception as e:
        return False, 'COS PUT 异常: %s' % e


def cos_gen_presigned_url(object_key, expires=600):
    """生成 COS 对象预签名 GET URL（短时，浏览器可播放）。mock 模式返回占位 URL。"""
    if COS_ENGINE in ('mock', 'mock-fail'):
        # mock：无真实对象，URL 仅供链路测试展示（不可实际访问）
        return 'mock://cos/%s?expires=%d' % (object_key, expires)
    if not (COS_SECRET_ID and COS_SECRET_KEY and COS_BUCKET):
        return ''
    return _cos_sign_url(COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION, object_key, expires=expires)


def _wav_duration_ms(wav_bytes):
    """从 WAV 容器估算时长（毫秒）。解析 data chunk 长度与采样率。"""
    if not wav_bytes or wav_bytes[:4] != b'RIFF':
        return 0
    rate = 16000
    i = 12
    while i + 8 <= len(wav_bytes):
        cid = wav_bytes[i:i + 4]
        csz = struct.unpack('<I', wav_bytes[i + 4:i + 8])[0]
        if cid == b'fmt ':
            # fmt 块：offset 12 处是 sample rate（32 位）
            if csz >= 16 and i + 24 <= len(wav_bytes):
                rate = struct.unpack('<I', wav_bytes[i + 16:i + 20])[0] or 16000
        elif cid == b'data':
            return int(csz / (rate * 2) * 1000) if rate else 0
        i += 8 + csz + (csz & 1)
    return 0


def save_audio_asset(family_code, elder_id, language, text, audio_bytes, emotion=''):
    """保存原始音频（Phase 4B 跨设备云存储）：
    - COS 可用：上传对象 audio/{family_code}/{asset_id}.wav（私有桶），storage='cloud'
    - COS 失败/未配置：本地 audio_assets/ fallback，storage='local'
    - 元数据（含 storage_path/emotion）写 CloudBase audio_assets 集合
    任何失败都不阻断（ASR 照常返回）。返回 (asset_id, url, storage, storage_path)。"""
    asset_id = 'a' + _dt.now().strftime('%Y%m%dT%H%M%S') + '-' + uuid.uuid4().hex[:8]
    cos_key = 'audio/%s/%s.wav' % (family_code, asset_id)
    storage = 'local'
    url = ''
    if cos_available():
        ok, err = cos_put_object(cos_key, audio_bytes)
        if ok:
            storage = 'cloud'
            url = 'cos://' + cos_key
        else:
            print('[audio] COS 上传失败，回退本地: %s' % err)
    if storage == 'local':
        try:
            os.makedirs(AUDIO_DIR, exist_ok=True)
            with open(os.path.join(AUDIO_DIR, asset_id + '.wav'), 'wb') as f:
                f.write(audio_bytes)
            url = '/audio_assets/%s.wav' % asset_id
        except Exception as e:
            print('[audio] 本地保存失败(不影响回复): %s' % e)
    meta = {
        'asset_id': asset_id,
        'family_code': family_code,
        'elder_id': elder_id or '',
        'language': language or '',
        'text': text or '',
        'emotion': emotion or '',
        'mime': 'audio/wav',
        'duration_ms': _wav_duration_ms(audio_bytes),
        'storage': storage,
        'storage_path': cos_key if storage == 'cloud' else ('/audio_assets/%s.wav' % asset_id),
        'url': url,
        'created_at': _fam_now(),
    }
    if cb_available():
        try:
            cb_insert('audio_assets', meta)
        except Exception as e:
            print('[audio] 元数据入库失败(不影响回复): %s' % e)
    return asset_id, url, storage, cos_key if storage == 'cloud' else ('/audio_assets/%s.wav' % asset_id)


# ---------- HTTP Handler ----------
class Handler(http.server.BaseHTTPRequestHandler):
    def _send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_audio(self, audio_bytes, ctype='audio/wav'):
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(audio_bytes)))
        self.end_headers()
        self.wfile.write(audio_bytes)

    def _read_json(self, raw):
        try:
            return json.loads(raw)
        except Exception:
            return None

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/health':
            # Render 健康检查（部署验收标准）
            return self._send_json(200, {'status': 'ok'})
        if path == '/api/status':
            llm = llm_provider()
            return self._send_json(200, {
                'service': '银龄知音 · 三 Agent API',
                'apis': {
                    'companion': {'path': '/api/companion', 'integrated': True, 'engine': 'llm' if llm else 'local'},
                    'memory':    {'path': '/api/memory',    'integrated': True, 'engine': 'llm' if llm else 'local'},
                    'family':    {'path': '/api/family',    'integrated': True, 'engine': 'llm' if llm else 'local'},
                },
                'llm': {
                    'configured': bool(llm),
                    'provider': llm[0] if llm else None,
                    'model': llm[3] if llm else None,
                },
                'chat': {'path': '/api/chat', 'configured': bool(llm)},
                'tts':  {'path': '/api/tts',  'configured': bool(DASHSCOPE_API_KEY),
                         'engine': 'cosyvoice/' + TTS_MODEL},
                'asr':  {'path': '/api/asr',  'configured': bool(DASHSCOPE_API_KEY),
                         'engine': 'qwen3-asr' if DASHSCOPE_API_KEY else 'mock'},
                'family_share': {
                    'path': '/api/family-updates',
                    'storage': 'cloudbase' if cb_available() else 'local(fallback)',
                    'configured': cb_available(),
                },
            })
        if path == '/api/family/members':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            if not family_code:
                return self._send_json(400, {'error': 'family_code 必填'})
            caregiver_id = (q.get('caregiver_id') or [''])[0].strip() or None
            if caregiver_id:
                # Phase 3：caregiver 只返回自己有照护关系的 elder（「我的长辈」）
                elders, rels = fam_my_elders(family_code, caregiver_id)
                if not elders:
                    return self._send_json(200, {'family_code': family_code, 'caregiver_id': caregiver_id,
                                                 'members': [], 'relationships': [], 'permission': 'denied'})
                return self._send_json(200, {'family_code': family_code, 'caregiver_id': caregiver_id,
                                             'members': elders, 'relationships': rels, 'permission': 'granted'})
            members, storage = fam_list_members(family_code)
            return self._send_json(200, {'family_code': family_code, 'members': members, 'storage': storage})
        if path == '/api/family/relationships':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            if not family_code:
                return self._send_json(400, {'error': 'family_code 必填'})
            caregiver_id = (q.get('caregiver_id') or [''])[0].strip() or None
            elder_id = (q.get('elder_id') or [''])[0].strip() or None
            rels = fam_list_relationships(family_code, caregiver_id=caregiver_id, elder_id=elder_id)
            return self._send_json(200, {'family_code': family_code, 'relationships': rels})
        if path == '/api/family-updates':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            if not family_code:
                return self._send_json(400, {'error': 'family_code 必填'})
            caregiver_id = (q.get('caregiver_id') or [''])[0].strip() or None
            elder_id = (q.get('elder_id') or [''])[0].strip() or None
            # Phase 3：caregiver 只能读自己有 view_updates 关系的长辈
            if not caregiver_id:
                return self._send_json(403, {'error': '需要 caregiver_id 权限校验'})
            if elder_id and not fam_can(family_code, caregiver_id, elder_id, 'view_updates'):
                return self._send_json(403, {'error': '无权查看该长辈的数据'})
            if elder_id:
                updates, storage = fam_get_updates(family_code, limit=20, elder_id=elder_id)
            else:
                # 聚合：该 caregiver 有关系的全部长辈的 updates
                elders, _ = fam_my_elders(family_code, caregiver_id)
                updates, storage = [], 'local'
                for e in elders:
                    us, st = fam_get_updates(family_code, limit=20, elder_id=e['member_id'])
                    updates += us
                    if st == 'cloudbase':
                        storage = 'cloudbase'
                updates.sort(key=lambda x: x.get('created_at', ''), reverse=True)
            return self._send_json(200, {'family_code': family_code, 'elder_id': elder_id,
                                         'updates': updates, 'storage': storage})
        if path == '/api/family-messages':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            if not family_code:
                return self._send_json(400, {'error': 'family_code 必填'})
            member_id = (q.get('member_id') or [''])[0].strip() or None
            other_id = (q.get('other_id') or [''])[0].strip() or None
            caregiver_id = (q.get('caregiver_id') or [''])[0].strip() or None
            if not member_id:
                return self._send_json(400, {'error': 'member_id 必填'})
            m = _fam_find_member(family_code, member_id)
            if m is None:
                return self._send_json(403, {'error': '成员不存在于该家庭'})
            role = m.get('role')
            # Phase 3 权限：caregiver 只能读自己的消息，或经关系读自己照护长辈的消息
            if role in ('child', 'caregiver'):
                if not caregiver_id or caregiver_id != member_id:
                    return self._send_json(403, {'error': '无权读取该成员的消息'})
            elif caregiver_id:
                # caller 是 caregiver，想读某位 elder 的消息 → 必须有 send_messages 关系
                if not fam_can(family_code, caregiver_id, member_id, 'send_messages'):
                    return self._send_json(403, {'error': '无权查看该长辈的消息'})
            messages, storage = fam_get_messages(family_code, member_id=member_id, other_id=other_id, limit=50)
            return self._send_json(200, {'family_code': family_code, 'member_id': member_id,
                                         'messages': messages, 'storage': storage})
        # ===== Phase 4B：老人原声播放（鉴权 + COS 短时预签名 URL）=====
        if path == '/api/audio':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            asset_id = (q.get('asset_id') or [''])[0].strip()
            member_id = (q.get('member_id') or [''])[0].strip() or None   # 请求者成员 ID（elder 本人）
            caregiver_id = (q.get('caregiver_id') or [''])[0].strip() or None
            if not asset_id:
                return self._send_json(400, {'error': 'asset_id 必填'})
            # 1) 查 audio_assets 元数据
            meta = None
            if cb_available():
                docs = cb_find('audio_assets', {'asset_id': asset_id}, limit=5)
                if docs:
                    meta = next((d for d in docs if d.get('asset_id') == asset_id), None)
            if meta is None:
                return self._send_json(404, {'error': '音频不存在'})
            family_code = meta.get('family_code') or ''
            elder_id = meta.get('elder_id') or ''
            if not family_code or not elder_id:
                return self._send_json(404, {'error': '音频缺少归属信息'})
            # 2) 鉴权：elder 本人可播；caregiver 必须有 care_relationships.permissions.view_audio
            allowed = bool(member_id and member_id == elder_id)
            if not allowed and caregiver_id:
                allowed = fam_can(family_code, caregiver_id, elder_id, 'view_audio')
            if not allowed:
                return self._send_json(403, {'error': '无权播放该音频'})
            # 3) 生成播放 URL
            storage = meta.get('storage') or 'local'
            if storage == 'cloud':
                object_key = meta.get('storage_path') or ''
                if not object_key:
                    return self._send_json(502, {'error': '音频存储路径缺失'})
                audio_url = cos_gen_presigned_url(object_key, expires=600)
                if not audio_url:
                    return self._send_json(502, {'error': 'COS 未配置，无法生成播放链接'})
                expires_in = 600
            else:
                # local fallback：已过鉴权，返回本地相对路径
                audio_url = meta.get('url') or meta.get('storage_path') or ('/audio_assets/%s.wav' % asset_id)
                expires_in = 0
            return self._send_json(200, {'asset_id': asset_id, 'audio_url': audio_url,
                                         'expires_in': expires_in, 'storage': storage})
        if path == '/api/community':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            city = (q.get('city') or [''])[0].strip()
            district = (q.get('district') or [''])[0].strip()
            street = (q.get('street') or [''])[0].strip()
            include_stale = (q.get('include_stale') or ['0'])[0].strip() == '1'
            activities = cmt_find_active(city=city, district=district, street=street,
                                         include_stale=include_stale) or []
            return self._send_json(200, {
                'city': city, 'district': district, 'street': street,
                'activities': activities, 'count': len(activities),
                'storage': 'cloudbase' if cb_available() else 'local',
                'empty_hint': '暂时没有找到合适活动' if not activities else '',
            })
        if path == '/api/community/pending':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            member_id = (q.get('member_id') or [''])[0].strip() or None
            if not family_code or not member_id:
                return self._send_json(400, {'error': 'family_code 与 member_id 必填'})
            # 鉴权：caregiver 必须在该家庭有任意 active 照护关系
            if not any(r.get('status') == 'active' for r in fam_list_relationships(family_code, caregiver_id=member_id)):
                return self._send_json(403, {'error': '无权查看该家庭待核实活动'})
            pending = cmt_find_pending(family_code) or []
            return self._send_json(200, {'family_code': family_code, 'pending': pending, 'count': len(pending)})
        if path == '/api/debug/family':
            if not CLOUDBASE_DEBUG:
                return self._send_json(403, {'error': 'debug 接口未开启（config.env 设置 CLOUDBASE_DEBUG=1 后重启）'})
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            action = (q.get('action') or [''])[0]
            family_code = (q.get('family_code') or [''])[0].strip().upper()
            role = (q.get('role') or ['child'])[0]
            if action == 'status':
                return self._send_json(200, {
                    'cloudbase_configured': cb_available(),
                    'env': CLOUDBASE_ENV or '(未配置)',
                    'debug_enabled': CLOUDBASE_DEBUG,
                    'families': FAMILY_STORE['families'],
                    'members_count': {k: len(v) for k, v in FAMILY_STORE['members'].items()},
                    'updates_count': {k: len(v) for k, v in FAMILY_STORE['updates'].items()},
                })
            if not family_code:
                return self._send_json(400, {'error': 'family_code 必填'})
            if action == 'create':
                ok, fam, mem, err = fam_upsert_family(family_code, 'elder', '', name='调试长辈')
            elif action == 'join':
                ok, fam, mem, err = fam_upsert_family(family_code, 'child', 'c_debug_' + family_code)
            elif action == 'add_update':
                elder_id = (q.get('elder_id') or [''])[0].strip() or family_code
                storage = fam_add_update(family_code, elder_id, {
                    'type': 'family_attention', 'category': 'B',
                    'message': '调试写入：长辈表达了孤独情绪，建议主动联系或陪伴。',
                    'original_expression': '调试写入：一个人在家有些冷清',
                })
                return self._send_json(200, {'ok': True, 'storage': storage})
            elif action == 'list':
                updates, storage = fam_get_updates(family_code, limit=20)
                return self._send_json(200, {'family_code': family_code, 'updates': updates, 'storage': storage})
            elif action == 'members':
                members, storage = fam_list_members(family_code)
                return self._send_json(200, {'family_code': family_code, 'members': members, 'storage': storage})
            else:
                return self._send_json(400, {'error': 'action 支持 status/create/join/add_update/list/members'})
            if ok:
                return self._send_json(200, {'ok': True, 'family': fam, 'member': mem})
            return self._send_json(404, {'error': err})
        if path == '/':
            path = '/index.html'
        # 静态资源根 = 项目根/frontend（本地同源预览兼容；Render 上后端仅当 API，前端由 GitHub Pages 托管）
        base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'frontend')
        fp = os.path.normpath(os.path.join(base, path.lstrip('/')))
        if not os.path.isfile(fp):
            self.send_response(404)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'404 Not Found')
            return
        # 静态文件白名单：仅允许前端资源后缀；config.env 等敏感文件一律拒绝下载
        if os.path.splitext(fp)[1] not in ('.html', '.js', '.css', '.png', '.jpg', '.json', '.md', '.zip'):
            self.send_response(404)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.end_headers()
            self.wfile.write(b'404 Not Found')
            return
        ctype = {
            '.html': 'text/html; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.json': 'application/json; charset=utf-8',
            '.md': 'text/markdown; charset=utf-8',
            '.zip': 'application/zip',
        }.get(os.path.splitext(fp)[1], 'application/octet-stream')
        with open(fp, 'rb') as f:
            data = f.read()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        # CORS 预检：GitHub Pages（https）→ Render 的跨域 POST/JSON 请求必须先通过预检
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Key')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0) or 0)
        raw = self.rfile.read(n) if n else b''

        # ===== AI 陪伴 Agent =====
        if self.path == '/api/companion':
            data = self._read_json(raw)
            if not data or not data.get('text'):
                return self._send_json(400, {'error': 'missing text'})
            text = str(data['text']).strip()
            elder_id = str(data.get('elder_id', '')) or None
            # 记忆鉴权：elder_id 必须属于请求方 family_code 的成员，防跨家庭读取他人记忆
            family_code = str(data.get('family_code', '') or '').strip().upper()
            if elder_id and family_code and elder_id != family_code:
                if not fam_member_exists(family_code, elder_id):
                    return self._send_json(403, {'error': 'elder_id 不属于该家庭'})
            memories = data.get('memories') or (MEMORY_STORE.get(elder_id) if elder_id else None) or []
            # 统一把记忆归一为可读文本（兼容 dict 与字符串），供 prompt 与本地兜底使用
            mem_strs = []
            for m in memories:
                if isinstance(m, str):
                    mem_strs.append(m)
                elif isinstance(m, dict):
                    mem_strs.append(m.get('text') or m.get('title') or '')
            mem_strs = [m for m in mem_strs if m]
            partner_name = str(data.get('partner_name', '') or '阿福').strip()
            companion_system = COMPANION_SYSTEM.replace('{partner_name}', partner_name)
            d = llm_chat([
                {'role': 'system', 'content': companion_system},
                {'role': 'user', 'content': json.dumps({'text': text, 'memory': mem_strs}, ensure_ascii=False)},
            ], tool=COMPANION_TOOL)
            if d:
                reply = (d.get('reply') or '').strip()
                if reply:
                    # memory_hits 只保留确有来源的记忆原文，防模型伪造引用
                    hits = []
                    for m in (d.get('memory_hits') or []):
                        m = (m or '').strip()
                        if m and any(m in mem or mem in m for mem in mem_strs):
                            hits.append(m)
                    follow_up = (d.get('follow_up') or d.get('followup') or '').strip()
                    intent = (d.get('intent') or '').strip()
                    # 记忆可信度规则：说了"回忆"句式却没有来源 → 先看回复是否直接出现记忆原文
                    # （视为真实引用并补认）；仍无来源则判定为编造，回退本地安全回复
                    if not hits and COMPANION_CLAIM_RE.search(reply):
                        hits = companion_claim_hits(reply, mem_strs)
                    if not hits and COMPANION_CLAIM_RE.search(reply):
                        out = local_companion(text, mem_strs)
                        out['engine'] = 'local'
                        return self._send_json(200, out)
                    return self._send_json(200, {
                        'reply': reply,
                        'follow_up': follow_up,
                        'memory_hits': hits[:2],
                        'intent': intent,
                        'engine': 'llm',
                    })
            out = local_companion(text, mem_strs)
            out['engine'] = 'local'
            return self._send_json(200, out)

        # ===== AI 记忆 Agent =====
        if self.path == '/api/memory':
            data = self._read_json(raw)
            if not data or not data.get('text'):
                return self._send_json(400, {'error': 'missing text'})
            text = str(data['text']).strip()
            elder_id = str(data.get('elder_id', '')) or None
            # 记忆鉴权：elder_id 必须属于请求方 family_code 的成员，防跨家庭写入/污染他人记忆
            family_code = str(data.get('family_code', '') or '').strip().upper()
            if elder_id and family_code and elder_id != family_code:
                if not fam_member_exists(family_code, elder_id):
                    return self._send_json(403, {'error': 'elder_id 不属于该家庭'})
            d = llm_chat([
                {'role': 'system', 'content': '你是"银龄知音"的 AI 记忆 Agent。先判断老人的这句话是否值得记入人生故事（worth_remembering），'
                                              '值得记才提取时间/地点/人物/事件/情感要素，生成故事卡片标题、兴趣标签与一个回忆提问。'
                                              '普通寒暄（你好/谢谢/嗯嗯）、天气（今天下雨了）、日常闲聊、无长期价值的简单事实 → worth_remembering=false。'
                                              '只输出结构化字段。'},
                {'role': 'user', 'content': text},
            ], tool=MEMORY_TOOL)
            if not d:
                d = local_memory(text)
                engine = 'local'
            else:
                engine = 'llm'
                # LLM 未返回 worth_remembering 时，用本地规则兜底判断
                if 'worth_remembering' not in d:
                    d['worth_remembering'] = local_worth_remembering(text)
            worth = bool(d.get('worth_remembering'))
            if not worth:
                # 无记忆价值：不生成故事卡、不落库
                return self._send_json(200, {
                    'worth_remembering': False,
                    'entities': {'time': '', 'place': '', 'people': '', 'event': '', 'emotion': ''},
                    'category': '',
                    'story_card': None,
                    'interest_tags': [],
                    'quiz_question': None,
                    'engine': engine,
                    'stored': False,
                })
            mem = {
                'text': text,
                'title': d.get('title', ''),
                'category': d.get('category', ''),
                'tags': d.get('interest_tags', []),
            }
            if elder_id:
                MEMORY_STORE.setdefault(elder_id, []).append(mem)
            return self._send_json(200, {
                'worth_remembering': True,
                'entities': {
                    'time': d.get('time', ''), 'place': d.get('place', ''),
                    'people': d.get('people', ''), 'event': d.get('event', ''),
                    'emotion': d.get('emotion', ''),
                },
                'category': d.get('category', ''),
                'story_card': {'title': d.get('title', ''), 'content': text},
                'interest_tags': d.get('interest_tags', []),
                'quiz_question': d.get('quiz', ''),
                'engine': engine,
                'stored': bool(elder_id),
            })

        # ===== AI 家庭连接 Agent =====
        if self.path == '/api/family':
            data = self._read_json(raw)
            if not data or not data.get('text'):
                return self._send_json(400, {'error': 'missing text'})
            text = str(data['text']).strip()
            history = data.get('history') or []
            d = llm_family(text, history)
            if d:
                d['engine'] = 'llm'
                family_persist_hook(data, d)   # Phase 1：B 类家庭关注 → 持久化（失败不影响返回）
                return self._send_json(200, d)
            out = local_family(text)
            out['engine'] = 'local'
            family_persist_hook(data, out)
            return self._send_json(200, out)

        # ===== 家庭绑定（Phase 1：CloudBase 持久化；elder 建家 / caregiver 加入）=====
        if self.path == '/api/family/bind':
            data = self._read_json(raw)
            if not data or not data.get('family_code') or data.get('role') not in ('elder', 'child', 'caregiver'):
                return self._send_json(400, {'error': 'family_code 与 role(elder|caregiver) 必填'})
            family_code = str(data['family_code']).strip().upper()
            role = data['role']
            user_id = str(data.get('child_id') or data.get('user_id') or '').strip()
            # 多长辈：elder 设备重绑定携带已分配的 member_id；name/avatar 用于家庭成员展示
            member_id = str(data.get('member_id') or '').strip() or None
            name = str(data.get('name') or '').strip()
            avatar = str(data.get('avatar') or '').strip()
            ok, fam, mem, err = fam_upsert_family(family_code, role, user_id, name=name, avatar=avatar, member_id=member_id)
            if not ok:
                return self._send_json(404, {'error': err})
            # Phase 3：绑定即返回家庭 ID 与照护关系（caregiver 端「我的长辈」据此展示）
            rels = fam_list_relationships(family_code)
            return self._send_json(200, {
                'family_code': fam.get('family_code'),
                'family_id': fam.get('family_id') or _fam_family_id(family_code),
                'role': 'caregiver' if role in ('child', 'caregiver') else 'elder',
                'elder_id': (mem or {}).get('member_id') or fam.get('elder_id'),
                'member': mem,
                'child_ids': fam.get('child_ids') or [],
                'relationships': rels,
                'storage': 'cloudbase' if cb_available() else 'local',
            })

        # ===== Phase 2：家庭双向消息 =====
        if self.path == '/api/family-messages':
            data = self._read_json(raw)
            if not data or not data.get('family_code'):
                return self._send_json(400, {'error': 'family_code 必填'})
            if not data.get('sender_id') or not data.get('receiver_id'):
                return self._send_json(400, {'error': 'sender_id 与 receiver_id 必填'})
            if not (data.get('content') or '').strip():
                return self._send_json(400, {'error': '消息内容不能为空'})
            # Phase 3 权限：sender 必须是 caregiver（child 兼容），receiver 必须是 elder，
            # 且必须存在 active 照护关系（send_messages）。
            sender_m = _fam_find_member(data['family_code'], data['sender_id'])
            receiver_m = _fam_find_member(data['family_code'], data['receiver_id'])
            if sender_m is None or receiver_m is None:
                return self._send_json(403, {'error': '成员不存在于该家庭'})
            if sender_m.get('role') not in ('child', 'caregiver'):
                return self._send_json(403, {'error': '仅照护者可发消息'})
            if receiver_m.get('role') != 'elder':
                return self._send_json(403, {'error': '消息接收者必须是长辈'})
            if not fam_can(data['family_code'], data['sender_id'], data['receiver_id'], 'send_messages'):
                return self._send_json(403, {'error': '无该长辈的消息权限（care_relationships）'})
            doc, err = fam_add_message(
                data['family_code'], data['sender_id'], data.get('sender_role', 'caregiver'),
                data['receiver_id'], str(data['content']).strip(),
                sender_name=(data.get('sender_name') or '').strip())
            if not doc:
                return self._send_json(400, {'error': err})
            return self._send_json(200, {'message': doc, 'storage': err or 'cloudbase'})

        if self.path == '/api/family-messages/read':
            data = self._read_json(raw)
            if not data or not data.get('family_code') or not data.get('member_id'):
                return self._send_json(400, {'error': 'family_code 与 member_id 必填'})
            ids = data.get('message_ids') or None
            if isinstance(ids, str):
                ids = [ids]
            n = fam_mark_read(data['family_code'], data['member_id'], message_ids=ids)
            return self._send_json(200, {'updated': n})

        # ===== 原有：通用 LLM 中转 =====
        if self.path == '/api/chat':
            p = llm_provider()
            if not p:
                return self._send_json(500, {'error': '未配置 LLM（DASHSCOPE_API_KEY 或 LLM_API_KEY）'})
            try:
                data = json.loads(raw)
            except Exception:
                return self._send_json(400, {'error': 'invalid json'})
            data['model'] = p[3]
            url, key = p[1], p[2]
            try:
                r = requests.post(url, headers={
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + key,
                }, json=data, timeout=60)
                self.send_response(r.status_code)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Content-Length', len(r.content))
                self.end_headers()
                self.wfile.write(r.content)
            except Exception as e:
                self._send_json(502, {'error': str(e)})

        # ===== 百炼 CosyVoice TTS（前端朗读优先，任何设备可播）=====
        elif self.path == '/api/tts':
            data = self._read_json(raw)
            if data is None:
                return self._send_json(400, {'error': 'invalid json'})
            text = (data.get('text') or '').strip()
            if not text:
                return self._send_json(400, {'error': 'empty text'})
            if not DASHSCOPE_API_KEY:
                return self._send_json(500, {'error': 'DASHSCOPE_API_KEY 未配置'})
            try:
                audio = dashscope_tts(text)
                self._send_audio(audio, 'audio/wav')
            except Exception as e:
                self._send_json(502, {'error': str(e)})

        # ===== Phase 4：ASR（方言 + 原始音频保存 + mock 调试）=====
        # 引擎优先级：百炼 qwen3-asr（配 DASHSCOPE_API_KEY）→ mock（ASR_ENGINE=mock/mock-fail）
        elif self.path.split('?')[0] == '/api/asr':
            if not DASHSCOPE_API_KEY and ASR_ENGINE not in ('mock', 'mock-fail'):
                return self._send_json(500, {'error': 'DASHSCOPE_API_KEY 未配置'})
            audio = parse_multipart_audio(raw, self.headers.get('Content-Type', ''))
            if not audio:
                return self._send_json(400, {'error': 'no audio'})
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            lang = (q.get('language') or [''])[0].strip()          # 前端偏好键：mandarin/cantonese/…
            lang_code = ASR_LANG_MAP.get(lang, lang or '')          # 百炼 language 码：zh / yue / 空=自动
            family_code = (q.get('family_code') or [''])[0].strip().upper() or ''
            elder_id = (q.get('elder_id') or [''])[0].strip() or ''
            # 兜底：前端可能只传 elder_id，用成员记录反查 family_code（保证 storage_path 归属正确）
            if not family_code and elder_id:
                _m = cb_find('family_members', {'member_id': elder_id}, limit=5) if cb_available() else None
                if _m:
                    family_code = (_m[0].get('family_code') or '').strip().upper()
            try:
                text, emotion, engine = '', '', ''
                if ASR_ENGINE in ('mock', 'mock-fail'):
                    text, engine = _mock_asr(lang), 'mock'
                else:
                    # 百炼 qwen3-asr：方言自动识别时空置 language
                    text, emotion = dashscope_asr(audio, lang_code)
                    engine = 'qwen3-asr'
                asset_id, url, storage, storage_path = save_audio_asset(
                    family_code, elder_id, lang, text, audio, emotion=emotion)
                return self._send_json(200, {'text': text or '', 'emotion': emotion,
                                             'asset_id': asset_id, 'audio_url': url,
                                             'storage': storage, 'storage_path': storage_path,
                                             'language': lang, 'engine': engine})
            except Exception as e:
                return self._send_json(502, {'error': str(e)})

        # ===== Phase 5：社区活动（community_activities）=====
        # 原则：AI 只发现/筛选/推荐/解释，不创造活动/时间/地点/报名方式；未核实线索绝不直接展示给老人
        elif self.path == '/api/community/admin':
            data = self._read_json(raw)
            if data is None:
                return self._send_json(400, {'error': 'invalid json'})
            admin_key = (self.headers.get('X-Admin-Key') or '').strip()
            ok, r = cmt_admin_insert(data, admin_key)
            if not ok:
                return self._send_json(403, {'error': r})
            return self._send_json(200, {'activity_id': r, 'source_type': 'admin',
                                         'verification_status': 'verified'})
        elif self.path == '/api/community/clue':
            data = self._read_json(raw)
            if data is None:
                return self._send_json(400, {'error': 'invalid json'})
            ok, r = cmt_add_clue(data)
            if not ok:
                return self._send_json(502, {'error': r})
            return self._send_json(200, {'activity_id': r, 'source_type': 'user',
                                         'discovered_by': 'ai', 'verification_status': 'pending'})
        elif self.path == '/api/community/verify':
            data = self._read_json(raw)
            if data is None:
                return self._send_json(400, {'error': 'invalid json'})
            activity_id = (data.get('activity_id') or '').strip()
            action = (data.get('action') or '').strip()
            family_code = (data.get('family_code') or '').strip().upper()
            member_id = (data.get('member_id') or '').strip()
            if not activity_id or action not in ('confirm', 'reject') or not family_code or not member_id:
                return self._send_json(400, {'error': 'activity_id/action/family_code/member_id 必填'})
            # 鉴权：caregiver 必须在该家庭有 active 照护关系
            if not any(r.get('status') == 'active' for r in fam_list_relationships(family_code, caregiver_id=member_id)):
                return self._send_json(403, {'error': '无权核实该家庭线索'})
            ok, r = cmt_verify(activity_id, action, member_id, family_code)
            if not ok:
                return self._send_json(502, {'error': r})
            return self._send_json(200, {'activity_id': activity_id, 'action': action,
                                         'verification_status': 'verified' if action == 'confirm' else 'rejected',
                                         'verified_by': member_id if action == 'confirm' else None})
        else:
            self._send_json(404, {'error': 'not found'})

    def log_message(self, fmt, *args):
        pass


class YLZServer(socketserver.TCPServer):
    allow_reuse_address = True  # 开发期频繁重启避免 TIME_WAIT 端口占用


def main():
    import sys
    print("[START] main entered", flush=True)
    # 开发专用 PoC：python3.11 server.py --poc-runcommands（只读查询，不公开 HTTP API）
    if '--poc-runcommands' in sys.argv:
        sys.exit(0 if tcb_poc_runcommands() else 1)
    # 开发专用 CRUD 测试：python3.11 server.py --test-crud（insert/find/update + 清理，不公开 HTTP API）
    if '--test-crud' in sys.argv:
        sys.exit(0 if tcb_test_crud() else 1)
    print("[START] before network probe", flush=True)
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(1)   # 防止受限网络下 UDP connect 阻塞启动
        s.connect(('8.8.8.8', 80))
        local_ip = s.getsockname()[0]
        s.close()
    except Exception:
        local_ip = '127.0.0.1'
    print("[START] after network probe", flush=True)
    try:
        import qrcode
        qr = qrcode.QRCode(box_size=8, border=2)
        qr.add_data(f'http://{local_ip}:{PORT}/index.html')
        qr.make(fit=True)
        qr.make_image(fill_color='#4A3F38', back_color='#FBF4EC').save(
            os.path.join(os.path.dirname(os.path.abspath(__file__)), 'qrcode.png'))
    except Exception as e:
        print('QR 生成跳过:', e)
    llm = llm_provider()
    print('=' * 56)
    print('银龄知音已启动: http://%s:%d/index.html' % (local_ip, PORT), flush=True)
    print('三个 Agent API 已接入:')
    print('  POST /api/companion  AI 陪伴 Agent')
    print('  POST /api/memory     AI 记忆 Agent')
    print('  POST /api/family     AI 家庭连接 Agent')
    print('  GET  /api/status     接入状态')
    if llm:
        print('LLM 引擎: 已配置 · %s / %s' % (llm[0], llm[3]))
    else:
        print('LLM 引擎: 未配置 · 回退本地规则引擎')
    asr_engine = '百炼 qwen3-asr' if DASHSCOPE_API_KEY else 'mock'
    print('ASR 引擎: %s (语音识别)' % asr_engine)
    print('TTS 引擎: %s (%s, 音色 %s)' % ('百炼 CosyVoice' if DASHSCOPE_API_KEY else '未配置(浏览器语音兜底)',
                                           TTS_MODEL, TTS_VOICE))
    print('=' * 56)
    print("[START] before server bind", flush=True)
    try:
        httpd = YLZServer(('0.0.0.0', PORT), Handler)
        print("[START] server bound", flush=True)
        print("[START] serving", flush=True)
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
