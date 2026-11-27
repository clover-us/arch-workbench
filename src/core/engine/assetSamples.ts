export const SAMPLE_DOCKER_COMPOSE = `# Commerce Core · docker-compose.yml（含刻意注入的架构漂移项用于测试导入与漂移检测）
services:
  api-gateway:
    image: envoyproxy/envoy:v1.31
    ports:
      - "443:8443"
    depends_on:
      - order-service

  order-service:
    image: ghcr.io/org/order-service:1.23
    ports:
      - "9090:9090"
    depends_on:
      - inventory-service
      - payment-service
      - order-db
      - redis-cache
      - kafka
    environment:
      - DATABASE_URL=postgres://order-db:5432/orders
      - REDIS_ADDR=redis-cache:6379
      - KAFKA_BROKERS=kafka:9092

  inventory-service:
    image: ghcr.io/org/inventory-service:1.23
    depends_on:
      - kafka
      - redis-cache

  payment-service:
    image: ghcr.io/org/payment-service:21
    depends_on:
      - kafka

  notification-service:
    image: ghcr.io/org/notification-service:1.0
    depends_on:
      - kafka
    environment:
      - KAFKA_BROKERS=kafka:9092

  order-db:
    image: postgres:16
    ports:
      - "5432:5432"

  redis-cache:
    image: redis:7.2-alpine
    ports:
      - "6379:6379"

  kafka:
    image: bitnami/kafka:3.7
    ports:
      - "9092:9092"
`;

export const SAMPLE_PROTOBUF_CONTRACT = `syntax = "proto3";

package commerce.order.v1;

// Order Service gRPC 接口契约（新增 CancelOrder 与 ListUserOrders 用于演示接口同步与漂移检测）
service OrderService {
  rpc CreateOrder (CreateOrderReq) returns (CreateOrderResp);
  rpc GetOrder (GetOrderReq) returns (GetOrderResp);
  rpc RefundOrder (RefundOrderReq) returns (RefundOrderResp);
  rpc CancelOrder (CancelOrderReq) returns (CancelOrderResp);
  rpc ListUserOrders (ListUserOrdersReq) returns (ListUserOrdersResp);
}
`;

export const SAMPLE_OPENAPI_CONTRACT = `openapi: 3.0.3
info:
  title: API Gateway Public Contract
  version: 1.0.0
paths:
  /v1/orders:
    post:
      operationId: createOrder
      summary: 创建交易订单
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateOrderBody'
  /v1/orders/{id}:
    get:
      operationId: queryOrder
      summary: 查询订单详情
    delete:
      operationId: cancelOrder
      summary: 取消未支付订单（新增未登记接口）
  /v1/orders/{id}/refund:
    post:
      operationId: refundOrder
      summary: 发起退款申请
`;
