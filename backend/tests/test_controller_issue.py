import pytest


def _create_repo(test_client, auth_headers, name="issue-test-repo"):
    resp = test_client.post("/api/v1/repositories", json={
        "name": name, "description": "Issue test", "is_public": True,
    }, headers=auth_headers)
    return resp.json()["id"]


def test_create_issue(test_client, auth_headers):
    repo_id = _create_repo(test_client, auth_headers)
    response = test_client.post(f"/api/v1/repositories/{repo_id}/issues", json={
        "title": "Test Issue",
        "description": "A test issue",
    }, headers=auth_headers)
    assert response.status_code in (201, 200)
    assert response.json()["title"] == "Test Issue"


def test_list_issues(test_client, auth_headers):
    repo_id = _create_repo(test_client, auth_headers, "issue-list-repo")
    response = test_client.get(f"/api/v1/repositories/{repo_id}/issues", headers=auth_headers)
    assert response.status_code == 200


def test_get_issue(test_client, auth_headers):
    repo_id = _create_repo(test_client, auth_headers, "issue-get-repo")
    create_resp = test_client.post(f"/api/v1/repositories/{repo_id}/issues", json={
        "title": "Get Issue", "description": "test",
    }, headers=auth_headers)
    issue_number = create_resp.json()["issue_number"]
    response = test_client.get(
        f"/api/v1/repositories/{repo_id}/issues/{issue_number}", headers=auth_headers
    )
    assert response.status_code == 200
    assert response.json()["title"] == "Get Issue"


def test_close_issue(test_client, auth_headers):
    repo_id = _create_repo(test_client, auth_headers, "issue-close-repo")
    create_resp = test_client.post(f"/api/v1/repositories/{repo_id}/issues", json={
        "title": "Close me", "description": "test",
    }, headers=auth_headers)
    issue_number = create_resp.json()["issue_number"]
    response = test_client.post(
        f"/api/v1/repositories/{repo_id}/issues/{issue_number}/close",
        headers=auth_headers,
    )
    assert response.status_code == 200
    assert response.json()["status"] == "closed"


def test_filter_issues_by_status(test_client, auth_headers):
    repo_id = _create_repo(test_client, auth_headers, "issue-filter-repo")
    test_client.post(f"/api/v1/repositories/{repo_id}/issues", json={
        "title": "Open Issue", "description": "open",
    }, headers=auth_headers)
    response = test_client.get(
        f"/api/v1/repositories/{repo_id}/issues?status=open", headers=auth_headers
    )
    assert response.status_code == 200


def test_label_id_flows_from_labels_endpoint_to_issue(test_client, auth_headers):
    """回归：`/labels` 建的标签 id 必须能直接用于 Issue 关联。

    历史缺陷：`label_controller` 曾接在 `label_service`（写 `RepoLabel`）上，
    而 issue 的标签关联按 `Label.id` 校验，两套 id 互不相通——`PATCH` 返回
    200 但 `labels` 被静默清空，不报错。这条把接线钉死：建标签 → 用其 id
    挂到 issue → 详情里必须读得回来；再走 add/remove 路由各验一次。
    """
    repo_id = _create_repo(test_client, auth_headers, "issue-label-wiring-repo")
    issue_number = test_client.post(f"/api/v1/repositories/{repo_id}/issues", json={
        "title": "Label wiring", "description": "test",
    }, headers=auth_headers).json()["issue_number"]

    # 建标签（走 /labels 端点）
    label = test_client.post(f"/api/v1/repositories/{repo_id}/labels", json={
        "name": "bug", "color": "#d98282",
    }, headers=auth_headers)
    assert label.status_code == 201, label.text
    label_id = label.json()["id"]

    # GET /labels 返回的 id 与建出来的一致（同源，不是另一张表）
    listed = test_client.get(
        f"/api/v1/repositories/{repo_id}/labels", headers=auth_headers
    ).json()
    assert [l["id"] for l in listed] == [label_id]

    # 用这个 id 通过 PATCH 关联到 issue —— 旧缺陷在这里静默清空
    patched = test_client.patch(
        f"/api/v1/repositories/{repo_id}/issues/{issue_number}",
        json={"label_ids": [label_id]},
        headers=auth_headers,
    )
    assert patched.status_code == 200, patched.text
    assert [l["id"] for l in patched.json()["labels"]] == [label_id]

    detail = test_client.get(
        f"/api/v1/repositories/{repo_id}/issues/{issue_number}", headers=auth_headers
    ).json()
    assert [l["name"] for l in detail["labels"]] == ["bug"]

    # add/remove 路由同样认这个 id
    second = test_client.post(f"/api/v1/repositories/{repo_id}/labels", json={
        "name": "docs", "color": "#83a9c4",
    }, headers=auth_headers).json()["id"]
    added = test_client.post(
        f"/api/v1/repositories/{repo_id}/labels/{second}/add",
        json={"issue_number": issue_number},
        headers=auth_headers,
    )
    assert added.status_code == 200, added.text
    assert {l["id"] for l in added.json()["labels"]} == {label_id, second}

    removed = test_client.post(
        f"/api/v1/repositories/{repo_id}/labels/{second}/remove",
        json={"issue_number": issue_number},
        headers=auth_headers,
    )
    assert removed.status_code == 200, removed.text
    assert [l["id"] for l in removed.json()["labels"]] == [label_id]

