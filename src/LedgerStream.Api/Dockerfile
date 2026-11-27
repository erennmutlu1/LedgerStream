FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY Directory.Build.props Directory.Packages.props ./
COPY src/LedgerStream.Core/LedgerStream.Core.csproj src/LedgerStream.Core/
COPY src/LedgerStream.Infrastructure/LedgerStream.Infrastructure.csproj src/LedgerStream.Infrastructure/
COPY src/LedgerStream.Api/LedgerStream.Api.csproj src/LedgerStream.Api/
RUN dotnet restore src/LedgerStream.Api/LedgerStream.Api.csproj

COPY src/LedgerStream.Core/ src/LedgerStream.Core/
COPY src/LedgerStream.Infrastructure/ src/LedgerStream.Infrastructure/
COPY src/LedgerStream.Api/ src/LedgerStream.Api/
RUN dotnet publish src/LedgerStream.Api/LedgerStream.Api.csproj -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
EXPOSE 8080
ENV ASPNETCORE_URLS=http://+:8080
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "LedgerStream.Api.dll"]
