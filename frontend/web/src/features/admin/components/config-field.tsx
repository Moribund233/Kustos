import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * 管理面配置表单的单个字段。
 *
 * Agent 与 search 两个配置面板共用：两者的可写集、来源标注、重启语义完全
 * 一致，差别只在字段名。抽在这里避免两份几乎相同的渲染逻辑各自漂移。
 *
 * 锁定规则：不在后端 ``editable_keys`` 里、或来源是 ``env``（部署硬约束）
 * 的字段只读展示——给出会被拒绝的输入框比不给更糟。
 */

/** 用开关渲染的布尔字段（其余按文本框）。 */
const BOOL_FIELDS = new Set(["enabled", "triggers_enabled", "embedding_enabled"]);

/** 用下拉渲染的枚举字段。 */
const SELECT_FIELDS = new Set(["provider"]);

/**
 * 模型下拉的实际候选项。
 *
 * 上游 `/models` 返回的列表随时会变（模型下线、目录兜底与远端结果不一致），
 * 已保存的模型名可能不在候选里。Radix 找不到匹配项就显示空白，看起来像配置
 * 丢了——所以把当前值补进去，让界面如实显示库里存的是什么。
 */
function modelOptionsWithCurrent(
  value: string,
  options: readonly string[],
): readonly string[] {
  if (!value || options.includes(value)) return options;
  return [value, ...options];
}


export interface ConfigFieldProps {
  name: string;
  value: string;
  source?: string;
  editable: boolean;
  /** 需要重启进程才生效（如 arq worker 参数） */
  restart: boolean;
  /** provider 目录（仅 provider 字段使用） */
  providers?: { id: string; label: string }[];
  /** 上游模型列表（仅 model 字段使用；为空时退回文本框） */
  modelOptions?: string[];
  /**
   * 暂时不可用（保留控件外观但禁用交互）。
   *
   * 与 ``locked`` 的区别：``locked`` 是「这个值改不动」（env 钉死/后端白名单外），
   * 渲染成纯文本；``disabled`` 是「现在还不能改，但条件满足后可以」——典型场景是
   * 模型下拉必须先有可用的密钥。给出灰着但还在原位的控件，用户才知道缺什么。
   */
  disabled?: boolean;
  /** ``disabled`` 时在标签行解释原因（已翻译文案） */
  disabledHint?: string;
  onChange: (next: string) => void;
}

export function ConfigField({
  name,
  value,
  source,
  editable,
  restart,
  providers = [],
  modelOptions = [],
  disabled = false,
  disabledHint,
  onChange,
}: ConfigFieldProps) {
  const { t } = useTranslation();
  const locked = !editable || source === "env";

  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-2 font-mono text-2xs">{name}</span>
        {source === "env" ? (
          <span className="text-amber-2 text-2xs">env</span>
        ) : restart ? (
          <span className="text-amber-2 text-2xs">{t("admin.cfgNeedsRestart")}</span>
        ) : null}
        {locked ? <span className="text-faint text-2xs">{t("admin.cfgReadOnly")}</span> : null}
        {!locked && disabled && disabledHint ? (
          <span className="text-amber-2 text-2xs">{disabledHint}</span>
        ) : null}
      </span>
      {locked ? (
        <span className="text-muted truncate font-mono text-xs">{value || "—"}</span>
      ) : BOOL_FIELDS.has(name) ? (
        <Select value={value === "true" ? "true" : "false"} onValueChange={onChange}>
          <SelectTrigger size="sm" className="border-edge-2 bg-ink-900/60 h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="true">{t("admin.cfgOn")}</SelectItem>
            <SelectItem value="false">{t("admin.cfgOff")}</SelectItem>
          </SelectContent>
        </Select>
      ) : SELECT_FIELDS.has(name) && providers.length ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger size="sm" className="border-edge-2 bg-ink-900/60 h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {providers.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : name === "model" ? (
        <Select
          value={value}
          onValueChange={onChange}
          disabled={disabled || !modelOptions.length}
        >
          <SelectTrigger
            size="sm"
            className="border-edge-2 bg-ink-900/60 h-8 w-full font-mono text-xs disabled:opacity-50"
          >
            <SelectValue placeholder={t("admin.cfgPickModel")} />
          </SelectTrigger>
          <SelectContent>
            {modelOptionsWithCurrent(value, modelOptions)
              .slice(0, 50)
              .map((id) => (
                <SelectItem key={id} value={id} className="font-mono text-xs">
                  {id}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className="h-8 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-50"
        />
      )}
    </label>
  );
}
