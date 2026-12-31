/**
 * members.ts — 成员列表共用组件：场上角色逐行（● = 当前），一行一成员。
 * 行内操作：换基座（白名单 = 工具栏角色菜单那四个）、隐藏 / 显示；点行身 = 切当前角色。
 * 消费方两处：导演台动画面板「成员」区（animation.ts）与角色弹窗「素体」区（page.ts）——
 * 同一套行式菜单，避免两处各写一份走样。
 */
import { el, icon, t, tf, toast } from "./ext";
import { sel } from "./widgets";
import type { StageController } from "3d-pose-art";

/* 换基座白名单 = 工具栏角色菜单那四个：其余注册基座没测过、直接换会乱；
   当前基座不在白名单里（老场景 / 自定义基座）时补一个显示档，别空着 */
const MEMBER_CHAR_KEYS = [
  { value: "bodyMale", label: t("标准男") },
  { value: "bodyFemale", label: t("标准女") },
  { value: "bodyFemaleAdult", label: t("成年女性") },
  { value: "ybot", label: "Y Bot" },
];

/* 纯图标钮：钮面只有图标，文案交给 title / aria-label（图标名见 studio lib/icons.ts） */
function iconBtn(title: string, iconName: string, onClick: () => void, extraClass = ""): HTMLButtonElement {
  const b = el("button", {
    class: "ns-director-btn ns-director-icon-btn" + (extraClass ? ` ${extraClass}` : ""),
    attrs: { type: "button", title, "aria-label": title },
    on: { click: onClick },
  }) as HTMLButtonElement;
  b.appendChild(icon(iconName, 14));
  return b;
}

export function createMemberList(stage: StageController): { el: HTMLElement; refresh: () => void } {
  const listEl = el("div", { class: "ns-director-clip-list" });
  const refresh = (): void => {
    let list: Array<{ id: number; key: string; active: boolean; visible: boolean }> = [];
    try {
      list = stage.memberTransforms();
    } catch {
      listEl.replaceChildren();
      return;
    }
    listEl.replaceChildren(...list.map((m, i) => {
      const options = MEMBER_CHAR_KEYS.some((c) => c.value === m.key)
        ? MEMBER_CHAR_KEYS
        : [...MEMBER_CHAR_KEYS, { value: m.key, label: m.key }];
      const charSel = sel(options, m.key, (v) => {
        void (async () => {
          try {
            stage.selectMember(m.id);
            await stage.switchCharacter(v);
            refresh();
          } catch (exc) {
            toast(tf("换基座失败：{0}", String(exc instanceof Error ? exc.message : exc)));
          }
        })();
      });
      /* 显隐 / 删除都用图标标识：eye = 显隐（隐藏态压暗 + title 换「显示」），trash = 删 */
      const hideBtn = iconBtn(
        m.visible ? t("隐藏") : t("显示"),
        "eye",
        () => {
          try {
            stage.setMemberVisible(m.id, !m.visible);
            refresh();
          } catch (exc) {
            toast(String(exc instanceof Error ? exc.message : exc));
          }
        },
        m.visible ? "" : "ns-director-btn-off",
      );
      /* 删自己这行：removeMemberById 点 id 裁（不用先切当前）；最后一个也删得掉——
         空场留给不要人物的纯布景镜头，「加角色」可再补 */
      const delBtn = iconBtn(t("删除该成员"), "trash", () => {
        try {
          stage.removeMemberById(m.id);
          refresh();
        } catch (exc) {
          toast(String(exc instanceof Error ? exc.message : exc));
        }
      });
      const rowEl = el("div", {
        class: "ns-director-clip-row ns-director-member-row" + (m.active ? " ns-director-clip-on" : ""),
        attrs: { role: "button", tabindex: "0", title: t("点行切当前角色") },
      }, [
        el("span", {
          class: "ns-director-clip-label",
          /* 当前行靠行底色区分，不加点：点会让有/无当前行的标签宽度不齐、下拉错位 */
          text: `成员 ${i + 1}${m.visible ? "" : t("（已隐藏）")}`,
        }),
        charSel,
        hideBtn,
        delBtn,
      ]) as HTMLElement;
      rowEl.onclick = (e) => {
        if ((e.target as HTMLElement).closest("select,button")) return;
        try {
          stage.selectMember(m.id);
          refresh();
        } catch (exc) {
          toast(String(exc instanceof Error ? exc.message : exc));
        }
      };
      return rowEl;
    }));
  };
  return { el: listEl, refresh };
}