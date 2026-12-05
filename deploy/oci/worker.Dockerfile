FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 HOME=/var/lib/nexus
WORKDIR /app
COPY requirements.txt requirements-healthcare.txt ./
RUN pip install --no-cache-dir --only-binary=:all: --extra-index-url https://download.pytorch.org/whl/cpu -r requirements-healthcare.txt \
    && useradd --system --uid 10001 --home-dir /var/lib/nexus nexus \
    && mkdir -p /var/lib/nexus/model-cache /var/lib/nexus/.torchxrayvision/models_data \
    && chown -R nexus /var/lib/nexus
COPY worker.py healthcare.py ./
USER nexus
CMD ["python", "-m", "uvicorn", "worker:app", "--host", "0.0.0.0", "--port", "8001"]
