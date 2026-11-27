FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY Directory.Build.props Directory.Packages.props ./
COPY src/LedgerStream.Core/LedgerStream.Core.csproj src/LedgerStream.Core/
COPY src/LedgerStream.Infrastructure/LedgerStream.Infrastructure.csproj src/LedgerStream.Infrastructure/
COPY src/LedgerStream.Worker/LedgerStream.Worker.csproj src/LedgerStream.Worker/
RUN dotnet restore src/LedgerStream.Worker/LedgerStream.Worker.csproj

COPY src/LedgerStream.Core/ src/LedgerStream.Core/
COPY src/LedgerStream.Infrastructure/ src/LedgerStream.Infrastructure/
COPY src/LedgerStream.Worker/ src/LedgerStream.Worker/
RUN dotnet publish src/LedgerStream.Worker/LedgerStream.Worker.csproj -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "LedgerStream.Worker.dll"]
