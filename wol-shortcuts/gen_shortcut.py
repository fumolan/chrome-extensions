#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成「唤醒178」快捷指令（.shortcut 文件）

用法:  python3 gen_shortcut.py
产物:  唤醒178.shortcut（未签名 plist）
       再用 macOS 自带命令签名后即可在 iOS / macOS 导入:
       shortcuts sign -m anyone -i 唤醒178.shortcut -o 唤醒178-signed.shortcut

动作序列化依据（逆向工程资料核对）：
- is.workflow.actions.downloadurl: WFHTTPBodyType=JSON 时用 WFJSONValues(WFDictionaryFieldValue)
- is.workflow.actions.repeat.count: WFControlFlowMode 0=开始 2=结束，GroupingIdentifier 配对
- is.workflow.actions.delay: WFDelayTime 数字秒
- is.workflow.actions.notification: WFNotificationActionTitle / WFNotificationActionBody
"""
import plistlib
from uuid import uuid4

# ------------------------- 配置（按需修改） -------------------------
HELPER = "http://10.168.1.233:8900"        # Mac 上辅助服务地址（wol_server.py）
PC_MAC = "D8:CB:8A:07:19:72"               # 要唤醒的电脑 MAC
PC_IP = "10.168.1.187"                     # 电脑 IP（用于 ping 检测）
BC_ADDR = "10.168.1.255"                   # 子网广播地址
WAIT_ROUNDS = 5                            # 轮询轮数（每轮服务端最长 15 秒）
WAIT_TIMEOUT = 15
# -------------------------------------------------------------------

def tok(s):
    """静态文本 -> WFTextTokenString"""
    return {"Value": {"string": s}, "WFSerializationType": "WFTextTokenString"}

def att(output_uuid, output_name):
    """引用某个动作的输出 -> WFTextTokenAttachment"""
    return {"Value": {"OutputUUID": output_uuid, "OutputName": output_name,
                      "Type": "ActionOutput"},
            "WFSerializationType": "WFTextTokenAttachment"}

def dict_field(items):
    """键值对 -> WFDictionaryFieldValue"""
    return {"Value": {"WFDictionaryFieldValueItems": items},
            "WFSerializationType": "WFDictionaryFieldValue"}

def item(k, v):
    return {"WFItemType": 0, "WFKey": tok(k), "WFValue": tok(v)}

def action(ident, params):
    return {"WFWorkflowActionIdentifier": "is.workflow.actions." + ident,
            "WFWorkflowActionParameters": params}

def notification(title, body):
    return action("notification", {
        "WFNotificationActionTitle": tok(title),
        "WFNotificationActionBody": body if isinstance(body, dict) else tok(body),
        "WFNotificationActionSound": False,
    })

G1 = str(uuid4()).upper()          # Repeat 分组 ID
U_WAKE, U_POLL, U_APPEND, U_LAST, U_MSG = (str(uuid4()).upper() for _ in range(5))

wait_url = f"{HELPER}/api/wait_online?ip={PC_IP}&timeout={WAIT_TIMEOUT}"

actions = [
    action("comment", {"WFCommentActionText":
        f"唤醒家庭电脑（{PC_IP}）\n"
        f"依赖 Mac 上的辅助服务：python3 wol_server.py 8900\n"
        f"手机与 Mac 需在同一 Wi-Fi；改目标请改 gen_shortcut.py 顶部配置重新生成"}),

    notification("唤醒 178", "正在发送魔数包…"),

    # POST /api/wake 发魔数包
    action("downloadurl", {
        "UUID": U_WAKE,
        "WFURL": tok(f"{HELPER}/api/wake"),
        "WFHTTPMethod": "POST",
        "WFHTTPBodyType": "JSON",
        "WFHTTPHeaders": dict_field([item("Content-Type", "application/json")]),
        "WFJSONValues": dict_field([item("mac", PC_MAC), item("bc", BC_ADDR)]),
    }),

    notification("唤醒 178", f"魔数包已发送 ✓ 等待电脑上线（最长约 {WAIT_ROUNDS * (WAIT_TIMEOUT + 3)} 秒，上线后通知你）"),

    # 轮询 wait_online：服务端长轮询，电脑一上线立即返回 up
    action("repeat.count", {
        "WFControlFlowMode": 0,
        "GroupingIdentifier": G1,
        "WFRepeatCount": WAIT_ROUNDS,
    }),
    action("delay", {"WFDelayTime": 3}),
    action("downloadurl", {
        "UUID": U_POLL,
        "WFURL": tok(wait_url),
        "WFHTTPMethod": "GET",
    }),
    action("appendvariable", {
        "UUID": U_APPEND,
        "WFInput": att(U_POLL, "URL 内容"),
        "WFVariableName": "结果",
    }),
    action("repeat.count", {"WFControlFlowMode": 2, "GroupingIdentifier": G1}),

    # 取最后一次检测结果组成通知文本
    action("getitemfromlist", {
        "WFInput": att(U_APPEND, "变量「结果」"),
        "WFItemRangeSpecifier": "Last Item",
        "UUID": U_LAST,
    }),
    action("gettext", {
        "WFTextActionText": {
            "Value": {
                "attachmentsByRange": {"{5, 1}": att(U_LAST, "列表项目")},
                "string": "电脑状态：\uFFFC（up=已上线 ✓ / down=未上线 ✗，检查 BIOS Wake on LAN 或辅助服务）",
            },
            "WFSerializationType": "WFTextTokenString",
        },
        "UUID": U_MSG,
    }),
    notification("唤醒 178", att(U_MSG, "文本")),
]

wf = {
    "WFWorkflowActions": actions,
    "WFWorkflowClientVersion": "12.0.5",
    "WFWorkflowIcon": {
        "WFWorkflowIconStartColor": 463140863,
        "WFWorkflowIconGlyphNumber": 59511,
    },
    "WFWorkflowImportQuestions": [],
    "WFWorkflowInputContentItemClasses": [
        "WFAppContentItem", "WFAppStoreAppContentItem", "WFArticleContentItem",
        "WFContactContentItem", "WFDateContentItem", "WFEmailAddressContentItem",
        "WFGenericFileContentItem", "WFImageContentItem", "WFiTunesProductContentItem",
        "WFLocationContentItem", "WFDCMapsLinkContentItem", "WFAVAssetContentItem",
        "WFPDFContentItem", "WFPhoneNumberContentItem", "WFRichTextContentItem",
        "WFSafariWebPageContentItem", "WFStringContentItem", "WFURLContentItem",
    ],
    "WFWorkflowTypes": [],
    "WFWorkflowMinimumClientVersion": 900,
    "WFWorkflowMinimumClientVersionString": "900",
    "WFWorkflowHasOutputFallback": False,
    "WFWorkflowHasShortcutInputVariables": False,
}

with open("唤醒178.shortcut", "wb") as f:
    plistlib.dump(wf, f, fmt=plistlib.FMT_BINARY)
print("已生成 唤醒178.shortcut（未签名）")
print("下一步: shortcuts sign -m anyone -i 唤醒178.shortcut -o 唤醒178-signed.shortcut")
