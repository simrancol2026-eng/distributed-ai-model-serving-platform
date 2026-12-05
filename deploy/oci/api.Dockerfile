FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
COPY src src
RUN mvn -B -ntp -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /src/target/spring-boot-0.0.1-SNAPSHOT.jar /app/nexus.jar
USER 10001:10001
ENTRYPOINT ["java", "-Xmx512m", "-jar", "/app/nexus.jar"]
