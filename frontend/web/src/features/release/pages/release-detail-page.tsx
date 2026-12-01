import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, Paperclip, Tag, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Chip } from "@/components/kit/kit";
import { SkeletonText } from "@/components/kit/skeletons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, getAccessToken } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { relativeTime } from "@/features/issue/api";
import { Markdown } from "@/lib/markdown/markdown";
import { useRepoBase } from "@/lib/repo-route";
import { useRepoStore } from "@/stores/repo-store";

interface ReleaseAsset {
  id: string;
  name: string;
  file_size: number;
}

interface Release {
  id: string;
  release_number: number;
  tag_name: string;
  name: string;
  description: string | null;
  author: { username: string | null } | null;
  is_draft: boolean;
  is_prerelease: boolean;
  created_at: string | null;
  assets?: ReleaseAsset[];
}

/** 单条 Release：详情、编辑、删除与附件管理。 */
export function ReleaseDetailPage() {
  const { t } = useTranslation();
  const { releaseNumber } = useParams<{ releaseNumber: string }>();
  const number = Number(releaseNumber);
  const repo = useRepoStore((state) => state.current);
  const repoId = repo?.id ?? "";
  const repoBase = useRepoBase();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const key = ["release", repoId, number];

  const query = useApiQuery<Release>({
    queryKey: key,
    enabled: !!repoId && Number.isInteger(number),
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/releases/{release_number}", {
        params: { path: { repo_id: repoId, release_number: number } },
      });
      if (!res.data) throw new Error(t("release.detailLoadFailed"));
      return res.data as unknown as Release;
    },
  });

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [isPrerelease, setIsPrerelease] = useState(false);

  const startEdit = () => {
    if (!query.data) return;
    setName(query.data.name);
    setDescription(query.data.description ?? "");
    setIsDraft(query.data.is_draft);
    setIsPrerelease(query.data.is_prerelease);
    setEditing(true);
  };

  const updateMutation = useApiMutation<void, void>(
    async () => {
      const res = await api.PATCH("/api/v1/repositories/{repo_id}/releases/{release_number}", {
        params: { path: { repo_id: repoId, release_number: number } },
        body: {
          name: name.trim(),
          description,
          is_draft: isDraft,
          is_prerelease: isPrerelease,
        } as never,
      });
      if (res.error) throw new Error(t("release.saveFailed"));
    },
    {
      onSuccess: async () => {
        toast.success(t("release.updated"));
        setEditing(false);
        await queryClient.invalidateQueries({ queryKey: key });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const deleteMutation = useApiMutation<void, void>(
    async () => {
      const res = await api.DELETE("/api/v1/repositories/{repo_id}/releases/{release_number}", {
        params: { path: { repo_id: repoId, release_number: number } },
      });
      if (res.error) throw new Error(t("release.deleteFailed"));
    },
    {
      onSuccess: () => {
        toast.success(t("release.deleted"));
        navigate(`${repoBase}/releases`, { replace: true });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const deleteAssetMutation = useApiMutation<void, string>(
    async (assetId) => {
      const res = await api.DELETE(
        "/api/v1/repositories/{repo_id}/releases/{release_number}/assets/{asset_id}",
        { params: { path: { repo_id: repoId, release_number: number, asset_id: assetId } } },
      );
      if (res.error) throw new Error(t("release.assetDeleteFailed"));
    },
    {
      onSuccess: async () => {
        toast.success(t("release.assetDeleted"));
        await queryClient.invalidateQueries({ queryKey: key });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const downloadAsset = async (asset: ReleaseAsset) => {
    const token = getAccessToken();
    const res = await fetch(
      `/api/v1/repositories/${repoId}/releases/${number}/assets/${asset.id}/download`,
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    );
    if (!res.ok) {
      toast.error(t("release.downloadFailed"));
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = asset.name;
    link.click();
    URL.revokeObjectURL(url);
  };

  const release = query.data;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <Link
        to={`${repoBase}/releases`}
        className="text-muted-2 hover:text-bone inline-flex items-center gap-1.5 text-xs"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        {t("release.backToList")}
      </Link>

      {!release ? (
        <div className="mt-5">
          {query.isLoading ? <SkeletonText lines={4} /> : <p className="text-muted-2 text-sm">{t("release.notFound")}</p>}
        </div>
      ) : (
        <div className="border-edge-2 bg-ink-900/50 mt-4 rounded-[12px] border p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Tag className="text-amber-2 size-4" aria-hidden="true" />
            <span className="text-amber-2 font-mono text-sm">{release.tag_name}</span>
            {release.is_draft ? <Chip active>{t("release.draft")}</Chip> : null}
            {release.is_prerelease ? <Chip active>{t("release.prerelease")}</Chip> : null}
          </div>

          {editing ? (
            <div className="mt-4 flex flex-col gap-3">
              <Input value={name} onChange={(event) => setName(event.target.value)} aria-label={t("release.releaseTitle")} />
              <textarea
                rows={8}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t("release.notesPlaceholder")}
                className="border-edge-2 bg-ink-950/60 text-bone focus:border-amber/40 w-full resize-y rounded-md border p-2.5 text-sm focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <Chip active={isDraft} onClick={() => setIsDraft((value) => !value)}>
                  {t("release.draft")}
                </Chip>
                <Chip active={isPrerelease} onClick={() => setIsPrerelease((value) => !value)}>
                  {t("release.prerelease")}
                </Chip>
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={!name.trim() || updateMutation.isPending} onClick={() => updateMutation.mutate()}>
                  {t("common.save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <h1 className="text-bone mt-3 text-xl font-semibold">{release.name}</h1>
              <p className="text-faint mt-1 font-mono text-2xs">
                #{release.release_number} · {release.author?.username ?? "unknown"} ·{" "}
                {release.created_at ? relativeTime(release.created_at) : "—"}
              </p>
              {release.description ? (
                <div className="text-muted mt-4 max-w-[80ch] text-sm leading-relaxed">
                  <Markdown content={release.description} />
                </div>
              ) : null}
              <div className="mt-5 flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={startEdit}>
                  {t("release.edit")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(t("release.deleteConfirm"))) deleteMutation.mutate();
                  }}
                  disabled={deleteMutation.isPending}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  {t("common.delete")}
                </Button>
              </div>
            </>
          )}

          <div className="border-edge-1 mt-6 border-t pt-4">
            <h2 className="text-bone-2 text-sm font-medium">{t("release.assets")}</h2>
            <ul className="mt-2 flex flex-col gap-2">
              {(release.assets ?? []).map((asset) => (
                <li key={asset.id} className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void downloadAsset(asset)}
                    className="text-muted-2 hover:text-bone inline-flex items-center gap-1.5 text-xs"
                  >
                    <Paperclip className="size-3" aria-hidden="true" />
                    {asset.name}
                  </button>
                  <button
                    type="button"
                    aria-label={t("release.assetDelete")}
                    className="text-muted-2 hover:text-rose ml-auto"
                    onClick={() => deleteAssetMutation.mutate(asset.id)}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
