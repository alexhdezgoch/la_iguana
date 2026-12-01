FROM python:3.12-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1
ENV PORT=8080

COPY ingest/ ./ingest/

EXPOSE 8080

CMD ["python3", "-m", "ingest.api"]
