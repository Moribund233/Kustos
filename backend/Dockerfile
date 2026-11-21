# =============================================================================
# Kustos Docker 多阶段构建 (生产环境)
#
# 构建说明:
#   docker build -t kustos:latest .
#
# 特性:
#   - 多阶段构建，减小镜像体积
#   - 使用 UV 替代 Poetry，更快的依赖安装
#   - 针对国内网络环境优化 (阿里云镜像源)
#   - 基于 pyproject.toml 安装依赖（更好的版本管理）
#
# 开发模式:
#   docker compose -f docker-compose.dev.yml up
#
# 生产模式:
#   docker compose -f docker-compose.yml up -d
#
# 注意:
#   - 前端目录 frontend/ 与 docker/、deploy/ 均在构建上下文之外
#   - 需要 pyproject.toml 和 README.md 来安装依赖
# =============================================================================

# ---- 构建阶段 ----
FROM python:3.12-slim AS builder

WORKDIR /build

# 针对国内网络环境优化: 配置清华 Debian 镜像源（不可达时回落官方源）
# 备用源: 部分网络出口对 mirrors.tuna.tsinghua.edu.cn 返回 403，镜像可用性
# 随出口变化，故先试镜像源，apt-get update 失败再改回官方源重试。
RUN sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list 2>/dev/null || \
    echo "deb http://mirrors.tuna.tsinghua.edu.cn/debian trixie main contrib non-free" > /etc/apt/sources.list; \
    apt-get update || { \
        echo "镜像源不可用，回落官方源"; \
        sed -i 's|mirrors.tuna.tsinghua.edu.cn|deb.debian.org|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true; \
        sed -i 's|mirrors.tuna.tsinghua.edu.cn|deb.debian.org|g' /etc/apt/sources.list 2>/dev/null || true; \
        apt-get update; \
    }

# 安装构建依赖
RUN apt-get install -y --no-install-recommends \
    gcc \
    g++ \
    libffi-dev \
    libgit2-dev \
    libpq-dev \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

# 配置清华 PyPI 镜像 (阿里云 CDN 会导致容器内 pip 下载长连接卡死)
ENV PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple/
ENV PIP_TRUSTED_HOST=pypi.tuna.tsinghua.edu.cn
ENV UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple/
# 清华镜像缺 aioboto3（返回 403），补一个官方源兜底：清华仍优先，
# 只在主索引查不到时回落，避免单个包让整次构建失败。
ENV UV_EXTRA_INDEX_URL=https://pypi.org/simple

# 安装 UV（镜像源不可用时回落官方源；回落那次必须显式 -i，
# 否则 PIP_INDEX_URL 仍指向失效镜像）
RUN pip install --no-cache-dir uv -i https://pypi.tuna.tsinghua.edu.cn/simple/ \
    || pip install --no-cache-dir uv -i https://pypi.org/simple

# 复制依赖定义文件（以 uv.lock 为准，避免与锁文件版本漂移）
COPY pyproject.toml uv.lock README.md ./

# 基于 uv.lock 导出精确依赖清单后安装
# 不构建项目本身：应用由运行阶段的 /app 源码直接提供（uvicorn app.main:app）
RUN uv export --frozen --no-dev --no-emit-project -o /tmp/requirements.txt \
    && uv pip install --system -r /tmp/requirements.txt

# ---- 运行阶段 ----
FROM python:3.12-slim AS runtime

# 针对国内网络环境优化: 配置清华 Debian 镜像源（不可达时回落官方源）
RUN sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || \
    sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list 2>/dev/null || \
    echo "deb http://mirrors.tuna.tsinghua.edu.cn/debian trixie main contrib non-free" > /etc/apt/sources.list; \
    apt-get update || { \
        echo "镜像源不可用，回落官方源"; \
        sed -i 's|mirrors.tuna.tsinghua.edu.cn|deb.debian.org|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true; \
        sed -i 's|mirrors.tuna.tsinghua.edu.cn|deb.debian.org|g' /etc/apt/sources.list 2>/dev/null || true; \
        apt-get update; \
    }

# 安装运行时系统依赖
# git: 用于程序化 Git 操作（创建 bare repo、分支管理等）
# libpq5: PostgreSQL 客户端库（psycopg2 运行时需要）
RUN apt-get install -y --no-install-recommends \
    git \
    libpq5 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 从构建阶段复制 Python 依赖
COPY --from=builder /usr/local/lib/python3.12/site-packages /usr/local/lib/python3.12/site-packages
COPY --from=builder /usr/local/bin /usr/local/bin

# 复制应用代码
COPY . /app/

# 创建非 root 用户
# /app/data/uploads 必须在这里建好并归 kustos 所有：compose 把 uploads 卷挂到
# 该路径，Docker 首次创建空卷时从镜像复制目录及其属主，卷才会对 uid 1000 可写。
RUN groupadd -g 1000 kustos && useradd -u 1000 -g kustos kustos \
    && mkdir -p /data/repositories /data/lfs /app/logs /app/data/uploads \
    && chown -R kustos:kustos /data /app /data/repositories /app/logs /app/data

# 切换到非 root 用户
USER kustos

# 暴露端口
EXPOSE 8000

# 默认使用 Uvicorn 运行（适合 Docker/K8s）
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "4", "--proxy-headers"]
