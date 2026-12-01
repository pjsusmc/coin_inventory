FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY run.py .

ENV COIN_DATA_DIR=/data \
    COIN_HOST=0.0.0.0 \
    COIN_PORT=8765 \
    PYTHONUNBUFFERED=1

VOLUME /data
EXPOSE 8765
CMD ["python", "run.py"]
