"""PR 评审请求（/reviewers）API 测试

覆盖三条路径：请求评审人（POST）、查看评审名单（GET）、撤回请求（DELETE），
以及它们与 ``pr_reviews``、Dashboard 待审阅卡片、仓库活动流之间的联动。

评审请求表与评审结论表是分开的：``pr_review_requests`` 记「请谁看」，
``pr_reviews`` 记结论。对外展示的名单要能同时反映两者。
"""
import pytest

from app.models.pull_request import PRReview
from app.models.repository_member import RepositoryMember
from tests.test_helpers import create_test_pr, create_test_repo, create_test_user


def _headers(user) -> dict:
    from app.services.auth.token_service import create_access_token

    token = create_access_token(
        {"sub": str(user.id), "username": user.username, "is_admin": user.is_admin}
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def reviewers_env(db, test_user):
    """仓库（test_user 所有）+ 一名在册成员 reviewer + 一个 PR"""
    repo = create_test_repo(db, name="reviewers-repo", owner_id=test_user.id)
    reviewer = create_test_user(db, username="reviewer1")
    db.add(
        RepositoryMember(
            repository_id=repo.id, user_id=reviewer.id, role="developer", is_active=True
        )
    )
    db.commit()
    pr = create_test_pr(db, repo.id, 1, "评审请求测试", author_id=test_user.id)
    return {"repo": repo, "reviewer": reviewer, "pr": pr, "owner": test_user}


REVIEWERS_URL = "/api/v1/repositories/{repo_id}/pull-requests/{pr_number}/reviewers"


def _reviewers_path(env) -> str:
    return REVIEWERS_URL.format(repo_id=env["repo"].id, pr_number=env["pr"].pr_number)


class TestRequestReviewers:
    def test_request_by_username_returns_pending_entry(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )

        assert resp.status_code == 201, resp.text
        entries = resp.json()
        assert len(entries) == 1
        entry = entries[0]
        assert entry["reviewer"]["username"] == "reviewer1"
        assert entry["state"] == "pending"
        assert entry["comment"] is None
        assert entry["reviewed_at"] is None
        assert entry["requested_by"]["username"] == reviewers_env["owner"].username
        assert entry["requested_at"]

    def test_request_is_idempotent(
        self, test_client, db, reviewers_env, auth_headers
    ):
        for _ in range(2):
            resp = test_client.post(
                _reviewers_path(reviewers_env),
                json={"usernames": ["reviewer1"]},
                headers=auth_headers,
            )
            assert resp.status_code == 201

        listed = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        assert listed.status_code == 200
        assert len(listed.json()) == 1

    def test_request_by_user_id(self, test_client, db, reviewers_env, auth_headers):
        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"user_ids": [str(reviewers_env["reviewer"].id)]},
            headers=auth_headers,
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()[0]["reviewer"]["username"] == "reviewer1"

    def test_unknown_reviewer_is_404(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["nobody-here"]},
            headers=auth_headers,
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["error"]["error_code"] == "pr_reviewer_not_found"

    def test_non_member_is_rejected(
        self, test_client, db, reviewers_env, auth_headers
    ):
        outsider = create_test_user(db, username="outsider")

        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"user_ids": [str(outsider.id)]},
            headers=auth_headers,
        )

        assert resp.status_code == 400, resp.text
        assert resp.json()["error"]["error_code"] == "pr_reviewer_not_member"
        # 校验失败不能留下半批请求
        listed = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        assert listed.json() == []

    def test_empty_payload_is_rejected(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.post(
            _reviewers_path(reviewers_env), json={}, headers=auth_headers
        )
        assert resp.status_code == 400, resp.text
        assert resp.json()["error"]["error_code"] == "pr_reviewer_required"

    def test_author_is_not_added_as_own_reviewer(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": [reviewers_env["owner"].username]},
            headers=auth_headers,
        )
        assert resp.status_code == 201, resp.text
        assert resp.json() == []

    def test_non_author_cannot_request(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=_headers(reviewers_env["reviewer"]),
        )
        assert resp.status_code == 403, resp.text


class TestListReviewers:
    def test_list_is_empty_before_any_request(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        assert resp.status_code == 200
        assert resp.json() == []

    def test_state_follows_submitted_review(
        self, test_client, db, reviewers_env, auth_headers
    ):
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )
        review = test_client.post(
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews",
            json={"status": "approved", "comment": "看过了"},
            headers=_headers(reviewers_env["reviewer"]),
        )
        assert review.status_code == 200, review.text

        listed = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        entry = listed.json()[0]
        assert entry["state"] == "approved"
        assert entry["comment"] == "看过了"
        assert entry["reviewed_at"] is not None

    def test_review_without_request_still_listed(
        self, test_client, db, reviewers_env, auth_headers
    ):
        """不请自来的评审也要出现在名单里，否则 API 消费方看到的人比实际少"""
        test_client.post(
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews",
            json={"status": "changes_requested", "comment": "有问题"},
            headers=_headers(reviewers_env["reviewer"]),
        )

        listed = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        assert listed.status_code == 200
        entries = listed.json()
        assert len(entries) == 1
        assert entries[0]["reviewer"]["username"] == "reviewer1"
        assert entries[0]["state"] == "changes_requested"
        assert entries[0]["requested_by"] is None
        assert entries[0]["requested_at"] is None


class TestRemoveReviewer:
    def test_remove_returns_remaining_list(
        self, test_client, db, reviewers_env, auth_headers
    ):
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )

        resp = test_client.delete(
            f"{_reviewers_path(reviewers_env)}/{reviewers_env['reviewer'].id}",
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json() == []

        listed = test_client.get(_reviewers_path(reviewers_env), headers=auth_headers)
        assert listed.json() == []

    def test_remove_unknown_request_is_404(
        self, test_client, db, reviewers_env, auth_headers
    ):
        resp = test_client.delete(
            f"{_reviewers_path(reviewers_env)}/{reviewers_env['reviewer'].id}",
            headers=auth_headers,
        )
        assert resp.status_code == 404, resp.text
        assert resp.json()["error"]["error_code"] == "pr_review_request_not_found"

    def test_remove_keeps_submitted_review(
        self, test_client, db, reviewers_env, auth_headers
    ):
        """撤回请求不等于撤销结论：评审记录保留"""
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )
        test_client.post(
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews",
            json={"status": "approved", "comment": "ok"},
            headers=_headers(reviewers_env["reviewer"]),
        )
        test_client.delete(
            f"{_reviewers_path(reviewers_env)}/{reviewers_env['reviewer'].id}",
            headers=auth_headers,
        )

        review = (
            db.query(PRReview)
            .filter(PRReview.pull_request_id == reviewers_env["pr"].id)
            .one_or_none()
        )
        assert review is not None
        assert review.status == "approved"


class TestReviewTimestamp:
    def test_editing_review_does_not_move_reviewed_at(
        self, test_client, db, reviewers_env, auth_headers
    ):
        """reviewed_at 记录首次提交结论的时间，改意见不该把它推到编辑时刻"""
        reviewer_headers = _headers(reviewers_env["reviewer"])
        url = (
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews"
        )

        first = test_client.post(
            url, json={"status": "approved", "comment": "初版意见"}, headers=reviewer_headers
        )
        assert first.status_code == 200
        reviewed_at = first.json()["reviewed_at"]
        assert reviewed_at is not None

        second = test_client.post(
            url, json={"status": "approved", "comment": "补充一句"}, headers=reviewer_headers
        )
        assert second.status_code == 200
        assert second.json()["comment"] == "补充一句"
        assert second.json()["reviewed_at"] == reviewed_at


class TestReviewRequestActivity:
    def test_request_and_removal_land_in_repository_activity(
        self, test_client, db, reviewers_env, auth_headers
    ):
        """dashboard 活动流读的是 activities 表，这里必须能查到（而非只写 pr_activities）"""
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )
        test_client.delete(
            f"{_reviewers_path(reviewers_env)}/{reviewers_env['reviewer'].id}",
            headers=auth_headers,
        )

        resp = test_client.get(
            f"/api/v1/repositories/{reviewers_env['repo'].id}/activities",
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text
        actions = [item["action"] for item in resp.json()["items"]]
        assert "review_requested" in actions
        assert "review_request_removed" in actions
        requested = [
            item for item in resp.json()["items"] if item["action"] == "review_requested"
        ]
        assert requested[0]["details"] == "reviewer1"


class TestDashboardPendingReviews:
    def test_pending_request_shows_up_for_reviewer(
        self, test_client, db, reviewers_env, auth_headers
    ):
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )

        resp = test_client.get(
            "/api/v1/users/me/review-requests", headers=_headers(reviewers_env["reviewer"])
        )
        assert resp.status_code == 200
        items = resp.json()
        assert len(items) == 1
        assert items[0]["pr_number"] == reviewers_env["pr"].pr_number
        assert items[0]["repository_path"] == reviewers_env["repo"].path

    def test_submitted_review_drops_out_of_pending(
        self, test_client, db, reviewers_env, auth_headers
    ):
        test_client.post(
            _reviewers_path(reviewers_env),
            json={"usernames": ["reviewer1"]},
            headers=auth_headers,
        )
        test_client.post(
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews",
            json={"status": "approved", "comment": "过了"},
            headers=_headers(reviewers_env["reviewer"]),
        )

        resp = test_client.get(
            "/api/v1/users/me/review-requests", headers=_headers(reviewers_env["reviewer"])
        )
        assert resp.status_code == 200
        assert resp.json() == []

    def test_review_without_request_does_not_count_as_pending(
        self, test_client, db, reviewers_env, auth_headers
    ):
        """只有被请求的人才进待审阅列表；直接评审的人不算「待我审」"""
        test_client.post(
            f"/api/v1/repositories/{reviewers_env['repo'].id}"
            f"/pull-requests/{reviewers_env['pr'].pr_number}/reviews",
            json={"status": "approved", "comment": "路过"},
            headers=_headers(reviewers_env["reviewer"]),
        )

        resp = test_client.get(
            "/api/v1/users/me/review-requests", headers=_headers(reviewers_env["reviewer"])
        )
        assert resp.json() == []
