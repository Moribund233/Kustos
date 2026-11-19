import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Lamp, ToneAvatar } from "@/components/kit/kit";
import { SkeletonText } from "@/components/kit/skeletons";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslation } from "react-i18next";

import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";

/** GET /repositories/{id}/members 的行（member_service 返回模型字段 + user 摘要）。 */
interface MemberRow {
  id: string;
  user_id: string;
  role: string;
  is_active: boolean;
  user?: { id: string; username: string; full_name?: string | null } | null;
}

interface UserRow {
  id: string;
  username: string;
}

const ROLES = ["admin", "developer", "readonly"] as const;
const ROLE_KEYS: Record<string, string> = {
  owner: "settings.roleOwner",
  admin: "settings.roleAdmin",
  developer: "settings.roleDeveloper",
  readonly: "settings.roleReadonly",
};

const SELECT_CLASS =
  "h-8 min-w-0 w-auto gap-1.5 border-edge-2 bg-ink-950/60 px-2 text-xs font-normal";

/** Radix Select 的 value 不允许空串：占位项用哨兵值，提交前再判回。 */
const ADD_NONE = "__none__";

/**
 * 仓库成员与角色。
 *
 * 全局管理员与仓库角色是两套授权：这里只改仓库角色（owner/admin/developer/
 * readonly），最终由后端 `ACTION_MATRIX` 裁决。owner 行不允许改角色或移除。
 */
export function MembersSection({ repoId }: { repoId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [addUserId, setAddUserId] = useState(ADD_NONE);
  const [addRole, setAddRole] = useState<string>("developer");

  const membersQuery = useApiQuery<MemberRow[]>({
    queryKey: ["repo-members", repoId],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/members", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) throw new Error(t("settings.memberLoadFailed"));
      return (Array.isArray(res.data) ? res.data : []) as unknown as MemberRow[];
    },
  });

  const usersQuery = useApiQuery<UserRow[]>({
    queryKey: ["users"],
    queryFn: async () => {
      const res = await api.GET("/api/v1/users");
      return (Array.isArray(res.data) ? res.data : []) as UserRow[];
    },
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["repo-members", repoId] });

  const updateMutation = useApiMutation<void, { userId: string; body: Record<string, unknown> }>(
    async ({ userId, body }) => {
      const res = await api.PUT("/api/v1/repositories/{repo_id}/members/{user_id}", {
        params: { path: { repo_id: repoId, user_id: userId } },
        body: body as never,
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("settings.memberUpdateFailed"));
      }
    },
    { onSuccess: refresh, onError: (error) => toast.error(error.message) },
  );

  const addMutation = useApiMutation<void, void>(
    async () => {
      const res = await api.POST("/api/v1/repositories/{repo_id}/members", {
        params: { path: { repo_id: repoId } },
        body: { user_id: addUserId, role: addRole } as never,
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("settings.memberAddFailed"));
      }
    },
    {
      onSuccess: () => {
        toast.success(t("settings.memberAdded"));
        setAddUserId(ADD_NONE);
        void refresh();
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const removeMutation = useApiMutation<void, string>(
    async (userId) => {
      const res = await api.DELETE("/api/v1/repositories/{repo_id}/members/{user_id}", {
        params: { path: { repo_id: repoId, user_id: userId } },
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("settings.memberRemoveFailed"));
      }
    },
    {
      onSuccess: () => {
        toast.success(t("settings.memberRemoved"));
        void refresh();
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const members = membersQuery.data ?? [];
  const candidates = (usersQuery.data ?? []).filter(
    (user) => !members.some((member) => member.user_id === user.id),
  );

  return (
    <section className="border-edge-2 bg-ink-900/50 rounded-[12px] border p-5">
      <h2 className="text-bone text-base font-semibold">{t("settings.members")}</h2>
      <p className="text-muted-2 mt-1 text-xs">
        {t("settings.membersHint")}
      </p>

      <div className="mt-4 flex flex-col gap-2">
        {membersQuery.isLoading ? (
          <SkeletonText lines={3} />
        ) : members.length === 0 ? (
          <p className="text-muted-2 text-xs">{t("settings.noMembers")}</p>
        ) : (
          <ul className="border-edge-1 overflow-hidden rounded-md border">
            {members.map((member) => {
              const name = member.user?.username ?? member.user_id.slice(0, 8);
              const isOwner = member.role === "owner";
              return (
                <li
                  key={member.id}
                  className="border-edge-1 flex items-center gap-3 border-b px-3 py-2 last:border-b-0"
                >
                  <ToneAvatar initials={name.slice(0, 2).toUpperCase()} tone="slate" size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="text-bone-2 block truncate text-sm font-medium">{name}</span>
                    <span className="text-faint text-2xs">
                      {t(ROLE_KEYS[member.role] ?? member.role)}
                      {member.is_active ? "" : ` · ${t("settings.inactive")}`}
                    </span>
                  </span>
                  <Lamp tone={member.is_active ? "good" : "neutral"} />
                  {isOwner ? null : (
                    <>
                      <Select
                        value={member.role}
                        onValueChange={(value) =>
                          updateMutation.mutate({ userId: member.user_id, body: { role: value } })
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={t("common.roleOf", { name })}
                          className={SELECT_CLASS}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ROLES.map((role) => (
                            <SelectItem key={role} value={role}>
                              {t(ROLE_KEYS[role] ?? role)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <button
                        type="button"
                        className="text-muted-2 hover:text-amber-2 text-xs transition-colors"
                        onClick={() =>
                          updateMutation.mutate({
                            userId: member.user_id,
                            body: { is_active: !member.is_active },
                          })
                        }
                      >
                        {member.is_active ? t("settings.deactivate") : t("settings.activate")}
                      </button>
                      <button
                        type="button"
                        aria-label={t("common.delete")}
                        className="text-muted-2 hover:text-rose transition-colors"
                        onClick={() => removeMutation.mutate(member.user_id)}
                      >
                        <Trash2 className="size-[13px]" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex items-center gap-2">
          <Select value={addUserId} onValueChange={setAddUserId}>
            <SelectTrigger
              size="sm"
              aria-label={t("settings.addMember")}
              className={`${SELECT_CLASS} min-w-0 flex-1`}
            >
              <SelectValue placeholder={t("settings.addMember")} />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  {user.username}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={addRole} onValueChange={setAddRole}>
            <SelectTrigger
              size="sm"
              aria-label={t("settings.roleAdmin")}
              className={`${SELECT_CLASS} w-[120px] flex-none`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((role) => (
                <SelectItem key={role} value={role}>
                  {t(ROLE_KEYS[role] ?? role)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            onClick={() => addMutation.mutate()}
            disabled={addUserId === ADD_NONE || addMutation.isPending}
          >
            {t("settings.join")}
          </Button>
        </div>
      </div>
    </section>
  );
}
